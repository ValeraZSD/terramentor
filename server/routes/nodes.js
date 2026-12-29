// /api/nodes and /api/resources: the curriculum tree and a topic's saved links.
//
// Mounted in 2 blocks (see createApp in server/app.js), because the server
// registers other areas' routes between them and Express matches in registration
// order. A new route goes in the block it belongs with.
import db from '../database.js';
import { aiProvenance } from '../ai.js';
import { answerId, answerIso } from '../answerTime.js';
import { AttemptReusedError, checkMasteryEligibility, recordOnce, recordedOnce } from '../mastery.js';
import { COMPLETED_AT_ON_COMPLETE, LEAF_NODE, OPEN_WORK_LEAF, WORK_LEAF, nodeLabels } from '../today.js';
import { canProve } from '../readyToProve.js';
import { getProjectLanguage } from '../language.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { scheduleSearchWords } from '../searchWords.js';
import { isNodeWeight, sanitizeResourceType, VALID_NODE_STATUSES } from '../curriculumSchema.js';
import { sanitizeUrl } from '../urlSafety.js';
import { TAUGHT_SQL } from '../progress.js';
import { getGateConfig, getSetting } from '../settingsStore.js';
import { BY_APP, restore, softDelete } from '../softDelete.js';
import { emptiedAbove, lineOf, nestRefusal } from '../topicWork.js';
import { findResourcesForSubElement } from '../resourceSearch.js';
import { readLinkTitle } from '../linkReader.js';
import { lessonReadsLinks } from '../lessonSources.js';
import { uiLanguage } from '../settingsTools.js';
import { learnerGoal } from '../creationStages.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, errorFields, k, keyed } from '../clientError.js';
import { studyToday } from '../studyDay.js';
import { refreshTopicDates } from '../topicDates.js';
import { headStartsForProject } from '../headStart.js';
import { clearCelebrated } from '../completion.js';
import { markLearnerEdit } from '../courseUpdate.js';
import { lazyStatement, statementCache } from '../statements.js';

const app = routeTable('nodes');

// Query params are an API contract: an unrecognised one is rejected, not
// ignored, because a 200 with unfiltered rows reads as a successful filter.
const NODES_QUERY_PARAMS = ['status', 'leavesOnly', 'shape'];
// `shape=titles`: only what draws a course's rows by name (the creation
// screen's tree), none of the figures.
const NODES_SHAPES = ['titles'];

// What the outline draws, and nothing it does not: a topic's Overview,
// Material and notes stay on the server until the topic is opened
// (`GET /api/nodes/:id/text`); `has_text` says whether there is any. The text
// was most of a written course's payload, and the creation screen asked for
// the whole list again each time its front moved. `uuid`: which topic a row is,
// for an answer the page sends later (src/offline/topicNames.ts).
const OUTLINE_COLUMNS = `n.id, n.uuid, n.project_id, n.parent_id, n.title, n.status, n.is_note, n.role, n.position,
    n.scheduled_start, n.scheduled_end, n.estimated_weight,
    (IFNULL(LENGTH(n.description), 0) + IFNULL(LENGTH(n.notes), 0) > 0) AS has_text`;
const TITLE_COLUMNS = 'n.id, n.parent_id, n.title, n.is_note, n.position';

// The card counts ride along so the tree's rollup uses the server's progress
// rule (`topicFraction`, server/progress.js). Aggregated once, not per row:
// a correlated subquery would run per row. The grouping reads only this
// course's cards: SQLite does not push the outer `project_id` into it, so
// without its own filter it grouped every card in the library. `attempts` is
// the learner's own answers on the node (a seeded prior has none), which
// keeps a high-mastery topic from reading "Not started" (`leafStatus`,
// src/utils/tree.ts; `LEAF_STATUS`, server/today.js).
export function outlineSource(filters = []) {
    return `
        SELECT ${OUTLINE_COLUMNS},
               COALESCE(fc.cards, 0) AS cards, COALESCE(fc.seen, 0) AS seen,
               COALESCE(fc.lesson_cards, 0) AS lesson_cards,
               COALESCE(nm.total_attempts, 0) AS attempts,
               ${TAUGHT_SQL} AS taught
        FROM plan_nodes n
        LEFT JOIN node_mastery nm ON nm.node_id = n.id
        LEFT JOIN (
            SELECT f.node_id,
                   COUNT(*) AS cards,
                   SUM(CASE WHEN f.review_count > 0 AND f.last_reviewed IS NOT NULL THEN 1 ELSE 0 END) AS seen,
                   SUM(CASE WHEN f.origin = 'lesson' THEN 1 ELSE 0 END) AS lesson_cards
            FROM live_flashcards f
            WHERE f.node_id IN (SELECT id FROM live_nodes WHERE project_id = @projectId)
            GROUP BY f.node_id
        ) fc ON fc.node_id = n.id
        WHERE ${['n.project_id = @projectId', ...filters].join(' AND ')} ORDER BY n.position
    `;
}
const outlineStatement = statementCache();
const titlesStmt = lazyStatement(`SELECT ${TITLE_COLUMNS} FROM live_nodes n WHERE n.project_id = ? ORDER BY n.position`);

app.get('/api/projects/:projectId/nodes', (req, res) => {
    const unknown = Object.keys(req.query).filter(k => !NODES_QUERY_PARAMS.includes(k));
    if (unknown.length > 0) {
        return res.status(400).json({
            ...apiError(`Unknown query parameter(s): ${unknown.join(', ')}`),
            supported: NODES_QUERY_PARAMS,
        });
    }

    const { status, leavesOnly, shape } = req.query;
    if (status !== undefined && !VALID_NODE_STATUSES.includes(status)) {
        return res.status(400).json({
            ...apiError(`Invalid status "${status}"`),
            valid: VALID_NODE_STATUSES,
        });
    }
    if (shape !== undefined) {
        if (!NODES_SHAPES.includes(shape)) {
            return res.status(400).json({ ...apiError(`Invalid shape "${shape}"`), valid: NODES_SHAPES });
        }
        if (status !== undefined || leavesOnly !== undefined) {
            return res.status(400).json(apiError('shape=titles takes no filter'));
        }
        return res.json(titlesStmt().all(req.params.projectId));
    }

    const filters = [];
    const values = { projectId: req.params.projectId };
    if (status !== undefined) {
        filters.push('n.status = @status');
        values.status = status;
    }
    // Opt-in leaf scope: the unit progress counts are based on, so a caller can
    // reproduce node_count/completed_count.
    if (leavesOnly === 'true') filters.push(LEAF_NODE);

    refreshTopicDates();
    const nodes = outlineStatement(outlineSource(filters)).all(values);
    // `provable`: the gate would pass this topic now (`canProve`,
    // server/readyToProve.js). Asked only of open topics with evidence ending
    // today or earlier; today is included so a page left open past midnight
    // stays right.
    const gate = getGateConfig();
    const today = studyToday();
    const provable = new Set(provableTopicsStmt().all(req.params.projectId, today)
        .map(r => r.id).filter(id => canProve(id, gate)));
    // `head_start`: the seed still standing on the topic, `placement` or
    // `transfer`, or null (server/headStart.js; one the learner's answers
    // withdrew is gone). The outline marks it.
    const headStarts = headStartsForProject(Number(req.params.projectId));
    res.json(nodes.map(n => ({
        ...n,
        has_text: n.has_text === 1,
        provable: provable.has(n.id),
        head_start: headStarts.get(n.id)?.source ?? null,
    })));
});

// A topic's text, read when it is opened: the Overview (or a note's
// Material) and the learner's own notes, which the outline leaves out.
const nodeTextStmt = lazyStatement('SELECT id, description, notes FROM live_nodes WHERE id = ?');
app.get('/api/nodes/:id/text', (req, res) => {
    const row = nodeTextStmt().get(req.params.id);
    if (!row) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    res.json({ id: row.id, description: row.description ?? '', notes: row.notes ?? '' });
});

let provableTopics = null;
const provableTopicsStmt = () => (provableTopics ??= db.prepare(`
    SELECT n.id FROM plan_nodes n
    WHERE n.project_id = ? AND ${OPEN_WORK_LEAF}
      AND n.scheduled_end IS NOT NULL AND n.scheduled_end <= ?
      AND n.id IN (SELECT node_id FROM mastery_evidence)
`));

// Prepared once: a reorder carries a whole sibling list.
const nodeProjectStmt = db.prepare('SELECT id, project_id FROM live_nodes nodes WHERE id = ?');
const nodeRepositionStmt = db.prepare('UPDATE nodes SET position = ?, parent_id = ? WHERE id = ?');
const nodePositionStmt = db.prepare('UPDATE nodes SET position = ? WHERE id = ?');
const nodeParentStmt = db.prepare('SELECT parent_id, uuid, is_note FROM live_nodes nodes WHERE id = ?');
const firstChildStmt = db.prepare('SELECT * FROM live_nodes nodes WHERE parent_id = ? ORDER BY position LIMIT 1');
const nodeAuthoredStmt = db.prepare('SELECT title, description, is_note FROM live_nodes nodes WHERE id = ?');
const siblingGroupStmt = db.prepare('SELECT id, position FROM live_nodes nodes WHERE project_id = ? AND parent_id IS ? ORDER BY position, id');
// The course's rows after a move, in the outline's columns (no text).
const projectNodesStmt = db.prepare(`SELECT ${OUTLINE_COLUMNS} FROM live_nodes n WHERE n.project_id = ? ORDER BY n.position`);
const projectOutline = (projectId) => projectNodesStmt.all(projectId).map(n => ({ ...n, has_text: n.has_text === 1 }));
const nodeNoteStmt = db.prepare('SELECT is_note FROM live_nodes nodes WHERE id = ?');

// A phase or section a move emptied is removed with it: a childless row would
// count and teach as a topic. Only one holding nothing of its own
// (server/topicWork.js). `parents` are the rows topics or sections left; a note
// leaving empties nothing. Call in the move's transaction, after the move.
// `movedFrom(parentId)` names the rows that left that parent, so only their
// move's Undo (`undo-move`) may restore it. Returns what it removed.
function removeEmptied(parents, movedFrom) {
    const removed = [];
    for (const parentId of parents) {
        if (parentId == null) continue;
        const top = emptiedAbove(parentId, null);
        if (!top) continue;
        softDelete('nodes', top.id, { by: BY_APP });
        removedByMove.set(top.id, new Set(movedFrom(parentId)));
        if (removedByMove.size > 500) removedByMove.delete(removedByMove.keys().next().value);
        removed.push(top);
    }
    return removed;
}

// Removed row -> the rows whose move removed it. In memory: after a restart
// Undo is refused, never pointed at another move's row.
const removedByMove = new Map();

app.put('/api/nodes/reorder', (req, res) => {
    const { nodeIds, parentId } = req.body;
    if (!Array.isArray(nodeIds)) return res.status(400).json(apiError('nodeIds must be an array'));
    // A missing parentId would bind as NULL: the top level must be an explicit
    // `null`.
    if (parentId === undefined) return res.status(400).json(apiError('parentId is required (null for the top level)'));
    if (parentId !== null && !isId(parentId)) return res.status(400).json(apiError('parentId must be a node id or null'));
    if (!nodeIds.every(isId)) return res.status(400).json(apiError('nodeIds must be node ids'));
    if (new Set(nodeIds).size !== nodeIds.length) return res.status(400).json(apiError('nodeIds names a node twice'));

    // Re-parenting needs the same cycle guard as /move and /:id: a parent_id
    // cycle hangs the recursive CTE in DELETE.
    const rows = nodeIds.map(id => nodeProjectStmt.get(id));
    for (let i = 0; i < nodeIds.length; i++) {
        if (!rows[i]) return res.status(400).json(keyed("This topic isn't here any more. Reload the page."));
        if (rows[i].project_id !== rows[0].project_id) {
            return res.status(400).json(keyed("A topic can't move to another course."));
        }
        const bad = reparentError(nodeIds[i], parentId ?? null);
        if (bad) return res.status(400).json(keyed(bad));
    }
    // reparentError checks the parent against one node only, so the parent must
    // also share the batch's project.
    if (parentId != null) {
        const parent = nodeProjectStmt.get(parentId);
        if (!parent) return res.status(400).json(keyed('Parent node not found'));
        if (rows.length && parent.project_id !== rows[0].project_id) {
            return res.status(400).json(keyed("A topic can't move to another course."));
        }
    }
    // Rows that are not notes may not go under a studied topic (server/topicWork.js);
    // asked once the batch and its parent are known to be valid.
    const listedNotes = nodeIds.map(id => nodeNoteStmt.get(id)?.is_note);
    const nesting = nestRefusal(parentId ?? null, listedNotes.every(Boolean));
    if (nesting) return res.status(409).json(nesting);

    if (nodeIds.length === 0) return res.json({ success: true });
    const projectId = rows[0].project_id;
    const listed = new Set(nodeIds);
    const movedOut = nodeIds.map(id => ({ id, ...nodeParentStmt.get(id) })).filter(n => n.parent_id !== (parentId ?? null));
    const removed = db.transaction(() => {
        nodeIds.forEach((id, index) => nodeRepositionStmt.run(index, parentId, id));
        // A list may not be the whole group (a stale tab), leaving unnamed rows
        // tied on old numbers. Renumber the group as one: by position, a listed
        // row first on a tie.
        const group = siblingGroupStmt.all(projectId, parentId)
            .sort((a, b) => a.position - b.position || Number(!listed.has(a.id)) - Number(!listed.has(b.id)));
        group.forEach((n, index) => { if (n.position !== index) nodePositionStmt.run(index, n.id); });
        const topics = movedOut.filter(n => !n.is_note);
        return removeEmptied([...new Set(topics.map(n => n.parent_id))],
            (p) => topics.filter(n => n.parent_id === p).map(n => n.id));
    })();
    for (const n of movedOut) markLearnerEdit('node', n.uuid, ['parent']);
    if (removed.length) scheduleNodeSync();
    res.json({ success: true, nodes: projectOutline(projectId), removed });
});

// Where a new node may hang: an existing project, and either the root or a node
// in that same project (the foreign key checks neither, and would accept the
// row's own id as parent). Every route creating a node under a caller-named
// parent asks this. Returns `{ status, error }` or null.
function newNodePlacementError(projectId, parentId, isNote = 0) {
    const project = db.prepare('SELECT id FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) return { status: 404, ...keyed('Course not found') };
    if (parentId == null) return null;
    const parent = db.prepare('SELECT id, project_id, is_note FROM live_nodes nodes WHERE id = ?').get(parentId);
    if (!parent) return { status: 400, ...keyed('Parent node not found') };
    if (parent.project_id !== project.id) return { status: 400, ...keyed('The parent node belongs to another course') };
    if (parent.is_note && !isNote) return { status: 400, ...keyed(TOPIC_UNDER_NOTE) };
    return null;
}

// Notes are material, not containers: the server's leaf rule counts a topic
// under a note, the client tree stops at the note, and replacing material
// deletes notes and their topics. Every door that re-parents or flips the note
// flag asks.
const TOPIC_UNDER_NOTE = k('A topic cannot go under a note: notes are material, not containers.');
const NOTE_HOLDING_TOPICS = k('This has topics under it, so it cannot become a note. Move them out first.');

// The mastery gate on marking a node `completed`, for every route that can. Only a topic is gated
// (sections and deck stages have no check); 'skipped' never gates. Mode 'off' and `override` bypass
// it. In 'advisory' mode the refusal is still returned, flagged advisory, and the learner can
// override. Returns the 400 body, or null when completion is allowed.
function completionGateRefusal(nodeId, override) {
    const gate = getGateConfig();
    if (override || gate.mode === 'off') return null;
    const node = db.prepare(`SELECT (${WORK_LEAF}) AS work FROM live_nodes n WHERE n.id = ?`).get(nodeId);
    if (!node?.work) return null;
    const eligibility = checkMasteryEligibility(nodeId, gate.threshold, gate.checkPass);
    if (eligibility.eligible) return null;
    // Worded on `shown_score`, what the gate read, so the refusal cannot
    // contradict itself.
    return {
        ...(eligibility.own_answers > 0
            ? keyed('Not proven yet — best mastery {{score}}% (need {{threshold}}%, or pass a mastery check).',
                { score: (eligibility.shown_score * 100).toFixed(0), threshold: (eligibility.threshold * 100).toFixed(0) })
            : gate.mode === 'advisory'
                ? keyed('Not proven yet. Take a quiz or mastery check to verify mastery, or mark it done anyway.')
                : keyed('Not proven yet. Take a quiz or mastery check to verify mastery.')),
        mastery_gate: true,
        advisory: gate.mode === 'advisory',
        // The number the evidence view prints (`shown_score`).
        mastery_score: eligibility.shown_score,
        threshold: eligibility.threshold,
        evidence_count: eligibility.evidence_count,
    };
}

// SQLite stores these as sent and a JSON boolean fails the bind, so each
// validator returns the value to store, or undefined when refused.
const NOTE_FLAGS = new Map([[0, 0], [1, 1], [false, 0], [true, 1]]);
const noteFlag = (v) => NOTE_FLAGS.get(v);
const isPosition = (v) => Number.isSafeInteger(v) && v >= 0;
// An id named in a body: objects and booleans must not reach the bind.
const isId = (v) => Number.isSafeInteger(v) && v > 0;

// The title is NOT NULL and printed everywhere, so it must be a non-blank
// string; description and notes are text or null. Returns the refusal's body, or
// null; `creating` makes the title required. A blank title is the learner's
// (keyed); a wrong type only a program sends (apiError).
function nodeTextError({ title, description, notes }, creating) {
    if ((creating || title !== undefined) && (typeof title !== 'string' || !title.trim())) return keyed('A topic needs a title.');
    if (description != null && typeof description !== 'string') return apiError('description must be text.');
    if (notes != null && typeof notes !== 'string') return apiError('notes must be text.');
    return null;
}

const nodeExistsStmt = db.prepare('SELECT id, project_id, parent_id FROM live_nodes nodes WHERE id = ?');
const nextPositionStmt = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM live_nodes nodes WHERE project_id = ? AND parent_id IS ? AND id != ?');

// Thrown inside the create transaction to undo the insert when the gate refuses.
class GateRefused extends Error {
    constructor(refusal) { super('mastery gate'); this.refusal = refusal; }
}

app.post('/api/nodes', (req, res) => {
    const { project_id, parent_id, title, description, notes, status, is_note, first_topic } = req.body;
    const textError = nodeTextError(req.body, true);
    if (textError) return res.status(400).json(textError);
    if (!isId(project_id)) return res.status(400).json(apiError('project_id must be a project id.'));
    if (parent_id && !isId(parent_id)) return res.status(400).json(apiError('parent_id must be a node id or null.'));
    if (status !== undefined && !VALID_NODE_STATUSES.includes(status)) {
        return res.status(400).json(apiError(`Invalid status "${status}".`));
    }
    const note = noteFlag(is_note ?? 0);
    if (note === undefined) return res.status(400).json(apiError('is_note must be 0 or 1.'));
    // A phase is made with its first topic in one write: an empty row between
    // two requests would read as a topic.
    if (first_topic !== undefined) {
        if (typeof first_topic !== 'string' || !first_topic.trim()) return res.status(400).json(keyed('A phase needs its first topic.'));
        if (note || (status !== undefined && status !== 'not_started')) {
            return res.status(400).json(apiError('first_topic makes a phase: not a note, and not started.'));
        }
    }
    const bad = newNodePlacementError(project_id, parent_id || null, note);
    if (bad) return res.status(bad.status).json(errorFields(bad));
    const nesting = nestRefusal(parent_id || null, note);
    if (nesting) return res.status(409).json(nesting);
    // A node created `completed` meets the same gate; it is asked of the
    // inserted row, so a refusal undoes the insert.
    const create = db.transaction(() => {
        const maxPos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 as pos FROM live_nodes nodes WHERE project_id = ? AND parent_id IS ?')
            .get(project_id, parent_id || null);
        const result = db.prepare(`
            INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position, completed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(project_id, parent_id || null, title, description || '', notes || '', status || 'not_started', note, maxPos.pos,
            status === 'completed' ? new Date().toISOString() : null);
        const id = Number(result.lastInsertRowid);
        if (status === 'completed') {
            const refusal = completionGateRefusal(id, req.body.override === true);
            if (refusal) throw new GateRefused(refusal);
        }
        if (first_topic !== undefined) insertTopic(project_id, id, first_topic.trim(), 0);
        // New work in a finished course: its next ending is a new one. Said here as
        // well as in the list, since this topic can be done before a list is read.
        if (!note && status !== 'completed' && status !== 'skipped') clearCelebrated(project_id);
        return id;
    });
    let id;
    try {
        id = create();
    } catch (err) {
        if (err instanceof GateRefused) return res.status(400).json(err.refusal);
        throw err;
    }
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(id);
    scheduleNodeSync();
    // A hand-built course has no search words until a sweep runs.
    scheduleSearchWords();
    if (first_topic === undefined) return res.json(node);
    res.json({ ...node, first_topic: firstChildStmt.get(id) });
});

// A topic made by the tree's own writes (a phase's first topic, the row added
// with a wrap): not started, no Overview, no notes.
const insertTopicStmt = db.prepare(`
    INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position)
    VALUES (?, ?, ?, ?, ?, 'not_started', 0, ?)
`);
const insertTopic = (projectId, parentId, title, position) => Number(
    insertTopicStmt.run(projectId, parentId, title, '', '', position).lastInsertRowid);

const completedLaterStmt = lazyStatement(`
    SELECT 1 FROM live_nodes nodes WHERE id = ? AND status = 'completed' AND julianday(completed_at) > julianday(?)`);

app.put('/api/nodes/:id', (req, res) => {
    const { title, description, notes, status, position, parent_id, is_note, estimated_weight } = req.body;
    // A status a page kept (server/answerTime.js) is set once. Asked before the
    // gate, which may have moved on since the first send.
    const keptId = status === undefined ? null : answerId();
    const keptSubject = `node:${Number(req.params.id)}`;
    if (keptId) {
        try {
            if (recordedOnce('status', keptId, keptSubject)) {
                const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
                return node ? res.json(node) : res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
            }
        } catch (err) {
            if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
            throw err;
        }
    }
    // Checked first: a missing id must 404, not run the UPDATE or reach the
    // gate's foreign key.
    const current = nodeExistsStmt.get(req.params.id);
    if (!current) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    const textError = nodeTextError(req.body, false);
    if (textError) return res.status(400).json(textError);
    if (parent_id != null && !isId(parent_id)) return res.status(400).json(apiError('parent_id must be a node id or null.'));
    const note = is_note === undefined ? undefined : noteFlag(is_note);
    if (is_note !== undefined && note === undefined) return res.status(400).json(apiError('is_note must be 0 or 1.'));
    if (position !== undefined && !isPosition(position)) {
        return res.status(400).json(keyed('Position must be a whole number, 0 or more.'));
    }
    // null clears the weight back to the default (computeLeafWeight).
    if (estimated_weight !== undefined && estimated_weight !== null && !isNodeWeight(estimated_weight)) {
        return res.status(400).json(keyed('Weight must be a non-negative number.'));
    }
    const setClauses = [];
    const values = [];

    if (title !== undefined) { setClauses.push('title = ?'); values.push(title); }
    if (description !== undefined) { setClauses.push('description = ?'); values.push(description ?? ''); }
    if (notes !== undefined) { setClauses.push('notes = ?'); values.push(notes ?? ''); }
    if (status !== undefined) {
        if (!VALID_NODE_STATUSES.includes(status)) {
            return res.status(400).json(apiError(`Invalid status "${status}".`));
        }

        if (status === 'completed') {
            const refusal = completionGateRefusal(current.id, req.body.override === true);
            if (refusal) return res.status(400).json(refusal);
        }

        // Only a verified 'completed' stamps completed_at, and an already
        // completed node keeps its date (COMPLETED_AT_ON_COMPLETE); skipped is
        // explicitly null. A kept press from before the topic was completed
        // does not take that back.
        if (!(keptId && status !== 'completed' && completedLaterStmt().get(current.id, answerIso()))) {
            setClauses.push('status = ?');
            values.push(status);
            setClauses.push(status === 'completed' ? `completed_at = ${COMPLETED_AT_ON_COMPLETE}` : 'completed_at = ?');
            values.push(status === 'completed' ? answerIso() : null);
        }
    }
    if (position !== undefined) { setClauses.push('position = ?'); values.push(position); }
    if (parent_id !== undefined) {
        const bad = reparentError(current.id, parent_id, { isNote: note });
        if (bad) return res.status(400).json(keyed(bad));
        if (parent_id !== current.parent_id) {
            const nesting = nestRefusal(parent_id, note ?? nodeNoteStmt.get(current.id).is_note);
            if (nesting) return res.status(409).json(nesting);
        }
        setClauses.push('parent_id = ?'); values.push(parent_id);
        // Moved under a new parent with no position, it goes last, not tied on
        // its old number.
        if (position === undefined && parent_id !== current.parent_id) {
            setClauses.push('position = ?');
            values.push(nextPositionStmt.get(current.project_id, parent_id, current.id).pos);
        }
    }
    if (note === 1 && db.prepare('SELECT 1 FROM live_nodes nodes WHERE parent_id = ? AND is_note = 0 LIMIT 1').get(req.params.id)) {
        return res.status(400).json(keyed(NOTE_HOLDING_TOPICS));
    }
    // A note turned into a topic where it stands nests a topic under its
    // parent, as a move there would.
    if (note === 0 && (parent_id === undefined || parent_id === current.parent_id) && nodeNoteStmt.get(current.id).is_note) {
        const nesting = nestRefusal(current.parent_id, 0);
        if (nesting) return res.status(409).json(nesting);
    }
    if (note === 0 && parent_id === undefined && db.prepare(
        'SELECT 1 FROM live_nodes n JOIN live_nodes p ON p.id = n.parent_id WHERE n.id = ? AND p.is_note = 1').get(req.params.id)) {
        return res.status(400).json(keyed(TOPIC_UNDER_NOTE));
    }
    if (note !== undefined) { setClauses.push('is_note = ?'); values.push(note); }
    if (estimated_weight !== undefined) { setClauses.push('estimated_weight = ?'); values.push(estimated_weight); }

    if (setClauses.length === 0) {
        if (keptId) recordOnce('status', keptId, () => ({ ok: true }), keptSubject);
        const existing = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
        return res.json(existing);
    }

    setClauses.push('updated_at = CURRENT_TIMESTAMP');
    values.push(req.params.id);

    const before = nodeAuthoredStmt.get(req.params.id);
    const moved = parent_id !== undefined && parent_id !== current.parent_id;
    let removed = [];
    recordOnce('status', keptId, () => {
        db.prepare(`UPDATE nodes SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
        // The kind the row had when it left: a topic that leaves as a note
        // still empties its phase, a note that leaves as a topic empties nothing.
        if (moved && !before.is_note) removed = removeEmptied([current.parent_id], () => [current.id]);
        return { ok: true };
    }, keptSubject);
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    // Learner edits: a course update touching these fields asks first
    // (server/courseUpdate.js). Only fields this save changed count; an editor
    // sends every field.
    const changed = (k) => (before[k] ?? null) !== (node[k] ?? null);
    markLearnerEdit('node', node.uuid, [
        title !== undefined && changed('title') && 'title', description !== undefined && changed('description') && 'description',
        note !== undefined && changed('is_note') && 'is_note',
        parent_id !== undefined && parent_id !== current.parent_id && 'parent',
    ]);
    // Only fields in a topic's embedded text warrant a sweep (`parent_id`
    // counts: the parent's title is part of it). Status changes are excluded:
    // they cannot move a topic in the semantic space.
    if (title !== undefined || description !== undefined || is_note !== undefined || parent_id !== undefined) {
        scheduleNodeSync();
    }
    // A phase the move emptied goes with it; the answer names it so the caller
    // can offer undo-move.
    res.json(removed.length ? { ...node, removed } : node);
});

// The phase or section a delete would leave empty (server/topicWork.js), which
// the delete takes too. A note empties nothing.
function deleteTakes(node) {
    return node && !node.is_note ? emptiedAbove(node.parent_id, node.id) : null;
}

// What deleting a node would take with it above it, so the confirm can say so
// before anything is deleted: `{ removes: { id, title, parent_id } | null }`.
app.get('/api/nodes/:id/delete-effect', (req, res) => {
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    res.json({ removes: deleteTakes(node) });
});

app.delete('/api/nodes/:id', (req, res) => {
    // Marked deleted with its subtree; documents and files stay until removed for
    // good (server/softDelete.js). A phase or section left empty goes too: the
    // delete is of that row, so Recently deleted lists one entry and its Restore
    // brings both back.
    const removed = db.transaction(() => {
        const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
        if (!node) return undefined;
        const above = deleteTakes(node);
        softDelete('nodes', above ? above.id : node.id);
        return above;
    })();
    if (removed === undefined) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    scheduleNodeSync();   // a deleted topic is no longer embeddable: the sweep drops its vector
    res.json({ success: true, removed });
});

// Re-parenting stays within the project and never under the node itself or a
// descendant: a `parent_id` cycle makes `buildTree` drop the loop and hangs the
// recursive CTE in DELETE /api/nodes/:id. Returns an error string or null; a
// visited set guards against an existing cycle. `isNote` is the note flag after
// the write when the same request changes it, else the stored one.
function reparentError(nodeId, parentId, { isNote } = {}) {
    if (parentId == null) return null;
    const child = db.prepare('SELECT id, project_id, is_note FROM live_nodes nodes WHERE id = ?').get(nodeId);
    const parent = db.prepare('SELECT id, project_id, parent_id, is_note FROM live_nodes nodes WHERE id = ?').get(parentId);
    if (!child) return k("This topic isn't here any more. Reload the page.");
    if (!parent) return k('Parent node not found');
    if (parent.project_id !== child.project_id) return k("A topic can't move to another course.");
    if (parent.id === child.id) return k("A topic can't go inside itself.");
    if (parent.is_note && !(isNote ?? child.is_note)) return TOPIC_UNDER_NOTE;
    const seen = new Set([parent.id]);
    let cur = parent;
    while (cur && cur.parent_id != null) {
        if (cur.parent_id === child.id) return k("A topic can't go inside itself.");
        if (seen.has(cur.parent_id)) break;
        seen.add(cur.parent_id);
        cur = db.prepare('SELECT id, parent_id FROM live_nodes nodes WHERE id = ?').get(cur.parent_id);
    }
    return null;
}

app.put('/api/nodes/:id/move', (req, res) => {
    const { parent_id, position } = req.body;
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    // The top level is an explicit `null`. A position past the end, or none,
    // means the end.
    if (parent_id === undefined) return res.status(400).json(apiError('parent_id is required (null for the top level)'));
    if (parent_id !== null && !isId(parent_id)) return res.status(400).json(apiError('parent_id must be a node id or null'));
    if (position !== undefined && !isPosition(position)) {
        return res.status(400).json(keyed('Position must be a whole number, 0 or more.'));
    }
    const bad = reparentError(node.id, parent_id);
    if (bad) return res.status(400).json(keyed(bad));
    if (parent_id !== node.parent_id) {
        const nesting = nestRefusal(parent_id, node.is_note);
        if (nesting) return res.status(409).json(nesting);
    }
    db.transaction(() => {
        placeNode(node, parent_id, position);
        if (parent_id !== node.parent_id && !node.is_note) removeEmptied([node.parent_id], () => [node.id]);
    })();
    if (parent_id !== node.parent_id) {
        markLearnerEdit('node', node.uuid, ['parent']);
        scheduleNodeSync();
    }
    res.json(projectOutline(node.project_id));
});

const moveNodeStmt = db.prepare('UPDATE nodes SET parent_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');

// Puts `node` under `parentId` at `position` (the end when none, or past the
// end) and numbers its new sibling group from 0. Call inside a transaction.
function placeNode(node, parentId, position) {
    const siblings = siblingGroupStmt.all(node.project_id, parentId).filter(s => s.id !== node.id);
    moveNodeStmt.run(parentId, node.id);
    siblings.splice(position ?? siblings.length, 0, { id: node.id, position: -1 });
    siblings.forEach((s, idx) => { if (s.position !== idx) nodePositionStmt.run(idx, s.id); });
}

/**
 * Put a topic in a new phase (at the top) or section (below it), keeping its
 * row (id, lessons, cards, answers, progress). The new row takes the topic's
 * place and the topic becomes its first row: the way to go deeper under a
 * studied topic.
 *
 *   body: { title, add?, move? }
 *     title  the new container's name
 *     add    a topic to make in it after the wrapped one
 *     move   a row to move in after it (a phase it empties goes)
 *   200: { container, nodes, removed }
 */
app.post('/api/nodes/:id/wrap', (req, res) => {
    const { title, add, move } = req.body ?? {};
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    if (node.is_note) return res.status(400).json(keyed('A note is material, so it cannot be put in a phase.'));
    if (typeof title !== 'string' || !title.trim()) {
        return res.status(400).json(node.parent_id == null ? keyed('A phase needs a name.') : keyed('A section needs a name.'));
    }
    if (add !== undefined && (typeof add !== 'string' || !add.trim())) return res.status(400).json(keyed('A topic needs a title.'));
    if (move !== undefined && !isId(move)) return res.status(400).json(apiError('move must be a node id.'));
    if (add !== undefined && move !== undefined) return res.status(400).json(apiError('Send add or move, not both.'));
    let moving = null;
    if (move !== undefined) {
        moving = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(move);
        if (!moving) return res.status(400).json(keyed("This topic isn't here any more. Reload the page."));
        if (moving.project_id !== node.project_id) return res.status(400).json(keyed("A topic can't move to another course."));
        // Under the wrapped topic's own line it would go under itself.
        if (lineOf(node.id).has(moving.id)) return res.status(400).json(keyed("A topic can't go inside itself."));
    }
    const { container, removed } = db.transaction(() => {
        // The group as it reads now (ties by id; the new row's id is highest),
        // so the new row takes the topic's exact place.
        const group = siblingGroupStmt.all(node.project_id, node.parent_id);
        const id = Number(db.prepare(`
            INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position)
            VALUES (?, ?, ?, ?, ?, 'not_started', 0, ?)
        `).run(node.project_id, node.parent_id, title.trim(), '', '', node.position).lastInsertRowid);
        moveNodeStmt.run(id, node.id);
        nodePositionStmt.run(0, node.id);
        group.map(s => (s.id === node.id ? { id, position: -1 } : s))
            .forEach((s, idx) => { if (s.position !== idx) nodePositionStmt.run(idx, s.id); });
        let removed = [];
        if (add !== undefined) {
            insertTopic(node.project_id, id, add.trim(), 1);
            // In here, so a wrap that fails leaves a finished course finished.
            clearCelebrated(node.project_id);
        }
        if (moving) {
            placeNode(moving, id, 1);
            // Renumber the group it left; moving leaves a gap there.
            siblingGroupStmt.all(node.project_id, moving.parent_id)
                .forEach((s, idx) => { if (s.position !== idx) nodePositionStmt.run(idx, s.id); });
            if (!moving.is_note) removed = removeEmptied([moving.parent_id], () => [moving.id]);
        }
        return { container: db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(id), removed };
    })();
    markLearnerEdit('node', node.uuid, ['parent']);
    if (moving && moving.parent_id !== container.id) markLearnerEdit('node', moving.uuid, ['parent']);
    scheduleNodeSync();
    scheduleSearchWords();
    res.json({ container, nodes: projectOutline(node.project_id), removed });
});

/**
 * Undo a move that emptied a phase or section: restore the removed row and put
 * the moved row back. Only while the moved row still stands where that move put
 * it (`from`); `parent_id` must lie in what `restore` brings back.
 *
 *   body: { parent_id, position, restore, from }
 *     restore  the removed phase or section (the highest)
 *     from     where the move put the row: its parent's id, null at top
 *   200: the course's rows, as /move
 */
app.post('/api/nodes/:id/undo-move', (req, res) => {
    const { parent_id, position, restore: removedId, from } = req.body ?? {};
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    if (!isId(parent_id) || !isId(removedId)) return res.status(400).json(apiError('parent_id and restore must be node ids.'));
    if (from !== null && !isId(from)) return res.status(400).json(apiError('from must be a node id or null.'));
    if (position !== undefined && !isPosition(position)) return res.status(400).json(keyed('Position must be a whole number, 0 or more.'));
    const notUndoable = { ...keyed('That can no longer be undone.'), code: 'not_undoable' };
    const removedRow = db.prepare('SELECT project_id, deleted_by FROM nodes WHERE id = ? /* with deleted */').get(removedId);
    // Only the row this node's move removed, not one another move emptied.
    if (!removedRow || removedRow.project_id !== node.project_id || removedRow.deleted_by !== BY_APP || node.parent_id !== from
        || !removedByMove.get(removedId)?.has(node.id)) {
        return res.status(409).json(notUndoable);
    }
    const failed = db.transaction(() => {
        const back = restore('nodes', removedId, { app: true });
        // Every refusal throws, so the transaction rolls back whatever ran.
        if (back.refused) throw new UndoRefused(keyed('That can no longer be undone.'));
        if (!lineOf(parent_id).has(removedId) || nestRefusal(parent_id, node.is_note)) throw new UndoRefused(keyed('That can no longer be undone.'));
        const bad = reparentError(node.id, parent_id);
        if (bad) throw new UndoRefused(keyed(bad));
        placeBack(removedId);
        placeNode(node, parent_id, position);
        return null;
    });
    let refusal;
    try {
        refusal = failed();
    } catch (err) {
        if (!(err instanceof UndoRefused)) throw err;
        refusal = err.refusal;
    }
    if (refusal) return res.status(409).json({ ...refusal, code: 'not_undoable' });
    removedByMove.delete(removedId);
    markLearnerEdit('node', node.uuid, ['parent']);
    scheduleNodeSync();
    res.json(projectOutline(node.project_id));
});

// Put a restored row before the first sibling numbered at or after it; siblings
// may have been renumbered.
function placeBack(id) {
    const row = db.prepare('SELECT id, project_id, parent_id, position FROM live_nodes nodes WHERE id = ?').get(id);
    const siblings = siblingGroupStmt.all(row.project_id, row.parent_id).filter(s => s.id !== id);
    siblings.splice(siblings.filter(s => s.position < row.position).length, 0, { id, position: -1 });
    siblings.forEach((s, idx) => { if (s.position !== idx) nodePositionStmt.run(idx, s.id); });
}

// Thrown inside the undo's transaction so the restore is rolled back with it.
class UndoRefused extends Error {
    constructor(refusal) { super('undo refused'); this.refusal = refusal; }
}

app.get('/api/nodes/:nodeId/resources', (req, res) => {
    const resources = db.prepare('SELECT * FROM live_resources resources WHERE node_id = ? ORDER BY position').all(req.params.nodeId);
    res.json(resources);
});

// Register before `/api/resources/:id`, or 'reorder' is captured as the id.
app.put('/api/resources/reorder', (req, res) => {
    const { resourceIds } = req.body;
    if (!Array.isArray(resourceIds)) return res.status(400).json(apiError('resourceIds must be an array'));
    if (!resourceIds.every(isId)) return res.status(400).json(apiError('resourceIds must be resource ids'));
    db.transaction(() => {
        resourceIds.forEach((id, index) => resourcePositionStmt.run(index, id));
    })();
    res.json({ success: true });
});

app.post('/api/resources', (req, res) => {
    const { node_id, title, url, type } = req.body;
    if (node_id == null) return res.status(400).json(apiError('node_id is required'));
    if (typeof title !== 'string') return res.status(400).json(keyed('A resource needs a title'));
    if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(node_id)) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    // The URL is rendered as an href, so every write path checks its scheme
    // (server/urlSafety.js).
    const checked = sanitizeUrl(url);
    if (!checked.ok) return res.status(400).json(keyed(checked.messageKey, checked.params));
    const maxPos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 as pos FROM live_resources resources WHERE node_id = ?').get(node_id);
    const result = db.prepare('INSERT INTO resources (node_id, title, url, type, position) VALUES (?, ?, ?, ?, ?)')
        .run(node_id, title, checked.url, sanitizeResourceType(type), maxPos.pos);
    const resource = db.prepare('SELECT * FROM live_resources resources WHERE id = ?').get(result.lastInsertRowid);
    res.json(resource);
});

// A link's done flag is 0 or 1; booleans are mapped, anything else refused.
const RESOURCE_DONE = new Map([[0, 0], [1, 1], [false, 0], [true, 1]]);
const resourcePositionStmt = db.prepare('UPDATE resources SET position = ? WHERE id = ?');

app.put('/api/resources/:id', (req, res) => {
    const { title, url, type, completed } = req.body;
    if (!db.prepare('SELECT 1 FROM live_resources resources WHERE id = ?').get(req.params.id)) return res.status(404).json(keyed('Resource not found'));
    if (title != null && typeof title !== 'string') return res.status(400).json(keyed('A resource title is text'));
    if (completed != null && !RESOURCE_DONE.has(completed)) return res.status(400).json(apiError('completed must be 0 or 1'));
    // COALESCE leaves an absent URL alone; a supplied one is checked and
    // normalized.
    let nextUrl = url;
    if (url !== undefined && url !== null) {
        const checked = sanitizeUrl(url);
        if (!checked.ok) return res.status(400).json(keyed(checked.messageKey, checked.params));
        nextUrl = checked.url;
    }
    // Same vocabulary gate the POST applies — the PUT wrote `type` straight
    // through. Only when one is supplied: sanitizeResourceType(undefined) is
    // 'article', which under COALESCE would rewrite the stored type on a
    // title-only edit.
    const nextType = type === undefined || type === null ? type : sanitizeResourceType(type);
    const before = db.prepare('SELECT title, url, type FROM live_resources resources WHERE id = ?').get(req.params.id);
    db.prepare('UPDATE resources SET title = COALESCE(?, title), url = COALESCE(?, url), type = COALESCE(?, type), completed = COALESCE(?, completed) WHERE id = ?')
        .run(title, nextUrl, nextType, completed == null ? null : RESOURCE_DONE.get(completed), req.params.id);
    const resource = db.prepare('SELECT * FROM live_resources resources WHERE id = ?').get(req.params.id);
    // Only what this save changed: ticking a link done sends its title too.
    markLearnerEdit('resource', resource.uuid, ['title', 'url', 'type'].filter(k => (before[k] ?? null) !== (resource[k] ?? null)));
    res.json(resource);
});

const liveResource = lazyStatement('SELECT * FROM live_resources resources WHERE id = ?');
/** The name a pasted link has until its page is read (`extractDomain`, src/components/ResourceList.tsx). */
const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// Name a link just pasted by its page's title (server/linkReader.js). Only while it is still named by its site: a name
// the learner gave, before or while the page is read, stays. A page that cannot be read leaves the row as it is.
// Nothing is opened with AI features off: docs/SECURITY.md promises no outbound connection then.
app.post('/api/resources/:id/title', async (req, res) => {
    const row = liveResource().get(req.params.id);
    if (!row) return res.status(404).json(keyed('Resource not found'));
    if (!row.url || row.title !== siteOf(row.url) || !lessonReadsLinks() || getSetting('ai_enabled', 'true') !== 'true') return res.json(row);
    const title = await readLinkTitle(row.url, { lang: uiLanguage(req.headers['accept-language']) });
    if (title) db.prepare('UPDATE resources SET title = ? WHERE id = ? AND title = ? AND url = ?').run(title, row.id, row.title, row.url);
    res.json(liveResource().get(row.id) ?? row);
});

app.delete('/api/resources/:id', (req, res) => {
    if (!softDelete('resources', Number(req.params.id))) return res.status(404).json(keyed('Resource not found'));
    res.json({ success: true });
});

export const nodeRoutes = app.takeRoutes();

// Resolve node ids to real titles for the planner's `[[open:…]]` markers, so the
// app never renders a topic name the model invented. Also says what the id is
// (`nodeLabels`, today.js), which the assistant's prepared writes depend on.
app.post('/api/nodes/labels', (req, res) => {
    res.json(nodeLabels(req.body?.ids));
});

// Curate resources for one topic on demand, the counterpart to
// `creation_find_resources`: needed when per-leaf curation is off at creation,
// or to top up a thin search. Appends; never removes.
app.post('/api/ai/nodes/:id/find-resources', async (req, res) => {
    const nodeId = Number(req.params.id);
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(nodeId);
    if (!node) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));

    const project = db.prepare('SELECT name, description, summary, generated_by FROM live_projects projects WHERE id = ?').get(node.project_id);

    // Ancestor titles disambiguate a generic leaf title for the curator.
    const ancestors = [];
    let cursor = node.parent_id;
    for (let depth = 0; cursor && depth < 10; depth++) {
        const parent = db.prepare('SELECT id, parent_id, title FROM live_nodes nodes WHERE id = ?').get(cursor);
        if (!parent) break;
        ancestors.unshift(parent.title);
        cursor = parent.parent_id;
    }

    try {
        const found = await findResourcesForSubElement(
            project?.name || '', ancestors[0] || '', ancestors[ancestors.length - 1] || '',
            node.title, node.description || '', undefined, learnerGoal(project || {}),
            getProjectLanguage(node.project_id)
        );
        const existing = new Set(
            db.prepare('SELECT url FROM live_resources resources WHERE node_id = ?').all(nodeId).map(r => r.url)
        );
        const fresh = found.filter(r => r.url && !existing.has(r.url));

        let maxPos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 as pos FROM live_resources resources WHERE node_id = ?').get(nodeId).pos;
        const insert = db.prepare('INSERT INTO resources (node_id, title, url, type, completed, position, generated_by) VALUES (?, ?, ?, ?, 0, ?, ?)');
        const provenance = aiProvenance({ job: 'courses' });
        db.transaction(() => {
            for (const r of fresh) insert.run(nodeId, r.title, r.url, r.type, maxPos++, provenance);
        })();

        res.json({
            added: fresh.length,
            resources: db.prepare('SELECT * FROM live_resources resources WHERE node_id = ? ORDER BY position').all(nodeId),
        });
    } catch (error) {
        console.error('[Resources] On-demand curation failed:', error);
        res.status(500).json(errorBody(error));
    }
});

export const labelRoutes = app.takeRoutes();
