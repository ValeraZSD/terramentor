// /api/nodes and /api/resources: the curriculum tree and a topic's saved links.
//
// Mounted in 2 blocks (see createApp in server/app.js), because the server
// registers other areas' routes between them and Express matches in registration
// order. A new route goes in the block it belongs with.
import db from '../database.js';
import { aiProvenance } from '../ai.js';
import { checkMasteryEligibility } from '../mastery.js';
import { COMPLETED_AT_ON_COMPLETE, LEAF_NODE, OPEN_WORK_LEAF, WORK_LEAF, nodeLabels } from '../today.js';
import { canProve } from '../readyToProve.js';
import { getProjectLanguage } from '../language.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { scheduleSearchWords } from '../searchWords.js';
import { isNodeWeight, sanitizeResourceType, VALID_NODE_STATUSES } from '../curriculumSchema.js';
import { sanitizeUrl } from '../urlSafety.js';
import { TAUGHT_SQL } from '../progress.js';
import { getGateConfig } from '../settingsStore.js';
import { BY_APP, restore, softDelete } from '../softDelete.js';
import { emptiedAbove, lineOf, nestRefusal } from '../topicWork.js';
import { findResourcesForSubElement } from '../resourceSearch.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, errorFields, k, keyed } from '../clientError.js';
import { studyToday } from '../studyDay.js';
import { refreshTopicDates } from '../topicDates.js';
import { headStartsForProject } from '../headStart.js';
import { markLearnerEdit } from '../courseUpdate.js';

const app = routeTable('nodes');

// NODES

// Query params are an API contract: an unrecognised one means the caller
// believes it asked for something we never did. Answering 200 with unfiltered
// rows reads as a successful filter and silently corrupts whatever the caller
// computes next, so reject instead of ignoring.
const NODES_QUERY_PARAMS = ['status', 'leavesOnly'];

app.get('/api/projects/:projectId/nodes', (req, res) => {
    const unknown = Object.keys(req.query).filter(k => !NODES_QUERY_PARAMS.includes(k));
    if (unknown.length > 0) {
        return res.status(400).json({
            ...apiError(`Unknown query parameter(s): ${unknown.join(', ')}`),
            supported: NODES_QUERY_PARAMS,
        });
    }

    const { status, leavesOnly } = req.query;
    if (status !== undefined && !VALID_NODE_STATUSES.includes(status)) {
        return res.status(400).json({
            ...apiError(`Invalid status "${status}"`),
            valid: VALID_NODE_STATUSES,
        });
    }

    const filters = ['n.project_id = ?'];
    const values = [req.params.projectId];
    if (status !== undefined) {
        filters.push('n.status = ?');
        values.push(status);
    }
    // Opt-in leaf scope: the unit of work the progress counts are based on.
    // Lets a caller reproduce node_count/completed_count without rebuilding
    // the tree client-side to find out which rows are section headers.
    if (leavesOnly === 'true') filters.push(LEAF_NODE);

    // The card counts ride along so the tree's own rollup can use the same
    // progress rule the server does (`topicFraction`, server/progress.js) —
    // without them the workspace bars would still be counting ticks while the
    // project card counts cards, which is exactly the two-numbers-for-one-thing
    // this app keeps having to fix. Aggregated once, not per row: a correlated
    // subquery here runs a thousand times on the big projects. `attempts` is
    // the learner's own answers on the node (a seeded prior has none), which
    // is what keeps a topic at mastery 0.98 from reading "Not started"
    // (`leafStatus`, src/utils/tree.ts; `LEAF_STATUS`, server/today.js).
    refreshTopicDates();
    const nodes = db.prepare(`
        SELECT n.id, n.uuid, n.project_id, n.parent_id, n.title, n.description, n.notes, n.status,
               n.is_note, n.role, n.position, n.scheduled_start, n.scheduled_end, n.estimated_weight,
               n.completed_at, n.created_at, n.updated_at,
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
            FROM live_flashcards f GROUP BY f.node_id
        ) fc ON fc.node_id = n.id
        WHERE ${filters.join(' AND ')} ORDER BY n.position
    `).all(...values);
    // `provable`: the mastery gate would pass this topic now (`canProve`,
    // server/readyToProve.js). Asked only of open topics with evidence whose
    // end date is today or earlier: the client's `isReadyToProve` needs it
    // only once the end has passed, and today's topics are included so a page
    // left open past midnight still has the answer.
    const gate = getGateConfig();
    const today = studyToday();
    const provable = new Set(provableTopicsStmt().all(req.params.projectId, today)
        .map(r => r.id).filter(id => canProve(id, gate)));
    // `head_start`: which seed still stands on the topic, `placement` or
    // `transfer` (server/headStart.js, so one the learner's own answers withdrew
    // is gone), or null. The outline marks it: after "64 topics start with a
    // head start" nothing on the tree said which 64.
    const headStarts = headStartsForProject(Number(req.params.projectId));
    res.json(nodes.map(n => ({
        ...n,
        provable: provable.has(n.id),
        head_start: headStarts.get(n.id)?.source ?? null,
    })));
});

let provableTopics = null;
const provableTopicsStmt = () => (provableTopics ??= db.prepare(`
    SELECT n.id FROM plan_nodes n
    WHERE n.project_id = ? AND ${OPEN_WORK_LEAF}
      AND n.scheduled_end IS NOT NULL AND n.scheduled_end <= ?
      AND n.id IN (SELECT node_id FROM mastery_evidence)
`));

// Hoisted: a reorder carries a whole sibling list, so preparing inside the loop
// re-compiles the same statement once per node on every drag.
const nodeProjectStmt = db.prepare('SELECT id, project_id FROM live_nodes nodes WHERE id = ?');
const nodeRepositionStmt = db.prepare('UPDATE nodes SET position = ?, parent_id = ? WHERE id = ?');
const nodePositionStmt = db.prepare('UPDATE nodes SET position = ? WHERE id = ?');
const nodeParentStmt = db.prepare('SELECT parent_id, uuid, is_note FROM live_nodes nodes WHERE id = ?');
const firstChildStmt = db.prepare('SELECT * FROM live_nodes nodes WHERE parent_id = ? ORDER BY position LIMIT 1');
const nodeAuthoredStmt = db.prepare('SELECT title, description, is_note FROM live_nodes nodes WHERE id = ?');
const siblingGroupStmt = db.prepare('SELECT id, position FROM live_nodes nodes WHERE project_id = ? AND parent_id IS ? ORDER BY position, id');
const projectNodesStmt = db.prepare('SELECT * FROM live_nodes nodes WHERE project_id = ? ORDER BY position');
const nodeNoteStmt = db.prepare('SELECT is_note FROM live_nodes nodes WHERE id = ?');

// A phase or section a move emptied goes with the move: left in place it is a
// childless row the leaf rule counts, plans and teaches as a topic. Only one
// that holds nothing of its own (server/topicWork.js), and as the app's own
// delete, so Recently deleted never offers an empty phase back; the move's Undo
// (`POST /api/nodes/:id/undo-move`) brings it back with its id, place and name.
// `parents` are the rows that topics or sections left: a note leaving its topic
// empties nothing, as the topic was never a phase. Runs inside the move's
// transaction, after the move. `movedFrom(parentId)` names the rows that left
// that parent, so the Undo of THEIR move is the only one that may bring the
// removed row back. Returns what it removed.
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

// A row a move removed -> the rows whose move removed it. In memory: the Undo
// lives in a toast for seconds, and after a restart it is refused, never
// pointed at a row another move removed.
const removedByMove = new Map();

app.put('/api/nodes/reorder', (req, res) => {
    const { nodeIds, parentId } = req.body;
    if (!Array.isArray(nodeIds)) return res.status(400).json(apiError('nodeIds must be an array'));
    // A missing parentId bound as NULL and moved every listed node to the top
    // level. The top level is `null`, said on purpose.
    if (parentId === undefined) return res.status(400).json(apiError('parentId is required (null for the top level)'));
    if (parentId !== null && !isId(parentId)) return res.status(400).json(apiError('parentId must be a node id or null'));
    if (!nodeIds.every(isId)) return res.status(400).json(apiError('nodeIds must be node ids'));
    if (new Set(nodeIds).size !== nodeIds.length) return res.status(400).json(apiError('nodeIds names a node twice'));

    // This path re-parents too, so it owes the same guard as /move and /:id:
    // a cycle in parent_id makes buildTree drop the loop from every view and
    // never terminates the recursive CTE in DELETE /api/nodes/:id. It had none.
    const rows = nodeIds.map(id => nodeProjectStmt.get(id));
    for (let i = 0; i < nodeIds.length; i++) {
        if (!rows[i]) return res.status(400).json(keyed('Node not found'));
        if (rows[i].project_id !== rows[0].project_id) {
            return res.status(400).json(keyed('A node cannot be moved into another project'));
        }
        const bad = reparentError(nodeIds[i], parentId ?? null);
        if (bad) return res.status(400).json(keyed(bad));
    }
    // reparentError only checks the parent against the node it is given, so a
    // null parentId (a move to the root) still needs the batch pinned to one
    // project — otherwise a mixed batch silently adopts rows from elsewhere.
    if (parentId != null) {
        const parent = nodeProjectStmt.get(parentId);
        if (!parent) return res.status(400).json(keyed('Parent node not found'));
        if (rows.length && parent.project_id !== rows[0].project_id) {
            return res.status(400).json(keyed('A node cannot be moved into another project'));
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
        // A list that is not the whole group (a tab that loaded before another
        // device added a row) left the rows it did not name on their old
        // numbers, tied with the listed ones, in an order nothing decides. The
        // group is renumbered as one: by position, a listed row first on a tie.
        const group = siblingGroupStmt.all(projectId, parentId)
            .sort((a, b) => a.position - b.position || Number(!listed.has(a.id)) - Number(!listed.has(b.id)));
        group.forEach((n, index) => { if (n.position !== index) nodePositionStmt.run(index, n.id); });
        const topics = movedOut.filter(n => !n.is_note);
        return removeEmptied([...new Set(topics.map(n => n.parent_id))],
            (p) => topics.filter(n => n.parent_id === p).map(n => n.id));
    })();
    for (const n of movedOut) markLearnerEdit('node', n.uuid, ['parent']);
    if (removed.length) scheduleNodeSync();
    res.json({ success: true, nodes: projectNodesStmt.all(projectId), removed });
});

// Where a NEW node may hang: an existing project, and either the root or a
// node that already exists in that same project. The foreign key alone checks
// neither the project nor that the parent is a different row — a parent from
// another project was accepted (deleting it then cascaded into this one), and
// so was the id the insert itself was about to take, a node that is its own
// parent. Every route that creates a node under a caller-named parent asks
// this; the other writers derive their parent from rows they just read.
// Returns `{ status, error }` or null.
function newNodePlacementError(projectId, parentId, isNote = 0) {
    const project = db.prepare('SELECT id FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) return { status: 404, ...keyed('Project not found') };
    if (parentId == null) return null;
    const parent = db.prepare('SELECT id, project_id, is_note FROM live_nodes nodes WHERE id = ?').get(parentId);
    if (!parent) return { status: 400, ...keyed('Parent node not found') };
    if (parent.project_id !== project.id) return { status: 400, ...keyed('The parent node belongs to another project') };
    if (parent.is_note && !isNote) return { status: 400, ...keyed(TOPIC_UNDER_NOTE) };
    return null;
}

// Notes are material attached to a topic, not containers. A topic filed under
// a note was counted as work by the server's leaf rule (LEAF_NODE reads a
// node's own children only) and as nothing by the client's tree, which stops
// at a note, so the project card and the tree on screen disagreed; and
// replacing a topic's material deletes its notes, which cascaded into any topic
// under them. Every door that re-parents a node or flips its note flag asks.
const TOPIC_UNDER_NOTE = k('A topic cannot go under a note: notes are material, not containers.');
const NOTE_HOLDING_TOPICS = k('This has topics under it, so it cannot become a note. Move them out first.');

// The mastery gate on marking a node `completed`, for every route that can.
// `override` lets the learner consciously mark a topic done without proving
// mastery (the "mark done anyway" path). 'skipped' never gates.
//
// Only a TOPIC is gated (a section, or a deck's stage, has no check to take). Gate mode 'off' and override bypass it. In 'advisory'
// mode we still return the gate response (so the UI can offer a mastery
// check) but flag it advisory — the learner can override. Returns the 400
// body, or null when the node may be completed.
function completionGateRefusal(nodeId, override) {
    const gate = getGateConfig();
    if (override || gate.mode === 'off') return null;
    const node = db.prepare(`SELECT (${WORK_LEAF}) AS work FROM live_nodes n WHERE n.id = ?`).get(nodeId);
    if (!node?.work) return null;
    const eligibility = checkMasteryEligibility(nodeId, gate.threshold, gate.checkPass);
    if (eligibility.eligible) return null;
    // Worded on `shown_score` (what the gate READ, raised by practice only up
    // to a ceiling under the line): "best mastery 99% (need 85%)" would
    // be a refusal that contradicts itself.
    return {
        ...(eligibility.own_answers > 0
            ? keyed('Not proven yet — best mastery {{score}}% (need {{threshold}}%, or pass a mastery check).',
                { score: (eligibility.shown_score * 100).toFixed(0), threshold: (eligibility.threshold * 100).toFixed(0) })
            : gate.mode === 'advisory'
                ? keyed('Not proven yet. Take a quiz or mastery check to verify mastery, or mark it done anyway.')
                : keyed('Not proven yet. Take a quiz or mastery check to verify mastery.')),
        mastery_gate: true,
        advisory: gate.mode === 'advisory',
        // The number the end card prints (`shown_score`), so the two never
        // disagree; practice alone keeps it under the line.
        mastery_score: eligibility.shown_score,
        threshold: eligibility.threshold,
        evidence_count: eligibility.evidence_count,
    };
}

// The fields SQLite would otherwise store as sent: a column's type does not
// stop `"yes"` landing in `is_note` or `"abc"` in `position` (which then sorts
// after every number), and a JSON boolean fails the bind with a 500. Each
// returns the value to store, or undefined when it must be refused.
const NOTE_FLAGS = new Map([[0, 0], [1, 1], [false, 0], [true, 1]]);
const noteFlag = (v) => NOTE_FLAGS.get(v);
const isPosition = (v) => Number.isSafeInteger(v) && v >= 0;
// An id named in a body. An object reached better-sqlite3 as named bindings
// and a boolean failed the bind: both were 500s.
const isId = (v) => Number.isSafeInteger(v) && v > 0;

// A topic's title is what every surface prints, and the column is NOT NULL: a
// missing title was a 500, a blank one a nameless row in the tree, a number was
// stored as "123.0" (a REAL bound to a TEXT column) and an object or null a
// 500. Description and notes are text, or null for empty. Returns the
// refusal's body, or null; `creating` makes the title required. A blank title
// is the learner's (keyed); text sent as another type only a program sends
// (apiError).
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
    // A phase (or a section) is made with its first topic, in one write: a row
    // made empty and filled by a second request is a topic to every reader in
    // between, and stays one when the second request never comes.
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
    // A node created `completed` meets the same gate as one marked completed
    // later, and gets its completed_at the same way. The gate is asked of the
    // inserted row, so the insert is undone when it refuses.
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
    // A course built by hand has no search words until a sweep runs, and
    // otherwise only a start, an import or a model change runs one.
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

app.put('/api/nodes/:id', (req, res) => {
    const { title, description, notes, status, position, parent_id, is_note, estimated_weight } = req.body;
    // Asked first: a missing id ran the UPDATE and answered 200 with no body,
    // and a `completed` one reached the mastery gate's foreign key as a 500.
    const current = nodeExistsStmt.get(req.params.id);
    if (!current) return res.status(404).json(keyed('Node not found'));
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

        setClauses.push('status = ?');
        values.push(status);
        // Only a verified 'completed' stamps completed_at, and an already
        // completed node keeps its date (COMPLETED_AT_ON_COMPLETE); skipped is
        // explicitly null.
        setClauses.push(status === 'completed' ? `completed_at = ${COMPLETED_AT_ON_COMPLETE}` : 'completed_at = ?');
        values.push(status === 'completed' ? new Date().toISOString() : null);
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
        // A node moved under another parent kept its old number among its new
        // siblings, tied with one of them. With no position given it goes last.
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
        const existing = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
        return res.json(existing);
    }

    setClauses.push('updated_at = CURRENT_TIMESTAMP');
    values.push(req.params.id);

    const before = nodeAuthoredStmt.get(req.params.id);
    const moved = parent_id !== undefined && parent_id !== current.parent_id;
    const removed = db.transaction(() => {
        db.prepare(`UPDATE nodes SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
        // The kind the row had when it left: a topic that leaves as a note
        // still empties its phase, a note that leaves as a topic empties nothing.
        return moved && !before.is_note ? removeEmptied([current.parent_id], () => [current.id]) : [];
    })();
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    // The editor is a person's hand: a course update that also changes one of
    // these fields asks before it overwrites it (server/courseUpdate.js). Only
    // a field this save CHANGED counts: an editor sends every field it shows.
    const changed = (k) => (before[k] ?? null) !== (node[k] ?? null);
    markLearnerEdit('node', node.uuid, [
        title !== undefined && changed('title') && 'title', description !== undefined && changed('description') && 'description',
        note !== undefined && changed('is_note') && 'is_note',
        parent_id !== undefined && parent_id !== current.parent_id && 'parent',
    ]);
    // Only the fields that make up a topic's embedded text are worth a sweep —
    // `parent_id` counts because the parent's title is part of it. A status
    // change is deliberately excluded: the feed writes those constantly and
    // none of them can move a topic in the semantic space.
    if (title !== undefined || description !== undefined || is_note !== undefined || parent_id !== undefined) {
        scheduleNodeSync();
    }
    // A phase the move emptied went with it, hidden from Recently deleted as
    // the app's own removal: the answer names it, as /move does, so the
    // caller can offer undo-move.
    res.json(removed.length ? { ...node, removed } : node);
});

// The phase or section a delete of this node would leave with nothing in it
// (server/topicWork.js), which the delete then takes too. A note leaves no
// phase empty: material is not a topic.
function deleteTakes(node) {
    return node && !node.is_note ? emptiedAbove(node.parent_id, node.id) : null;
}

// What deleting a node would take with it above it, so the confirm can say so
// before anything is deleted: `{ removes: { id, title, parent_id } | null }`.
app.get('/api/nodes/:id/delete-effect', (req, res) => {
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed('Node not found'));
    res.json({ removes: deleteTakes(node) });
});

app.delete('/api/nodes/:id', (req, res) => {
    // Marked deleted with its subtree; its documents and their files stay until
    // the topic is removed for good (server/softDelete.js). A phase or section
    // left with nothing in it goes too: the delete is of THAT row, which takes
    // this one with it, so Recently deleted lists one entry and its Restore (the
    // toast's Undo) brings both back with their ids, places and names.
    const removed = db.transaction(() => {
        const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
        if (!node) return undefined;
        const above = deleteTakes(node);
        softDelete('nodes', above ? above.id : node.id);
        return above;
    })();
    if (removed === undefined) return res.status(404).json(keyed('Node not found'));
    scheduleNodeSync();   // a deleted topic is no longer embeddable: the sweep drops its vector
    res.json({ success: true, removed });
});

// A node may be re-parented only within its own project, and never under
// itself or one of its descendants. The client (`isDescendantTarget` in the
// sidebar) already refuses such drops, but the API is the boundary that has to:
// a cycle in `parent_id` makes `buildTree` silently drop the loop from every
// view, and the `UNION ALL` recursive CTE in DELETE /api/nodes/:id never
// terminates — a hung server from one bad request. Returns an error string or
// null. A visited set guards the walk against a cycle that already exists.
// `isNote` is the node's note flag after the write, when the same request
// changes it; otherwise the stored one counts.
function reparentError(nodeId, parentId, { isNote } = {}) {
    if (parentId == null) return null;
    const child = db.prepare('SELECT id, project_id, is_note FROM live_nodes nodes WHERE id = ?').get(nodeId);
    const parent = db.prepare('SELECT id, project_id, parent_id, is_note FROM live_nodes nodes WHERE id = ?').get(parentId);
    if (!child) return k('Node not found');
    if (!parent) return k('Parent node not found');
    if (parent.project_id !== child.project_id) return k('A node cannot be moved into another project');
    if (parent.id === child.id) return k('A node cannot be its own parent');
    if (parent.is_note && !(isNote ?? child.is_note)) return TOPIC_UNDER_NOTE;
    const seen = new Set([parent.id]);
    let cur = parent;
    while (cur && cur.parent_id != null) {
        if (cur.parent_id === child.id) return k('A node cannot be moved under one of its own descendants');
        if (seen.has(cur.parent_id)) break;
        seen.add(cur.parent_id);
        cur = db.prepare('SELECT id, parent_id FROM live_nodes nodes WHERE id = ?').get(cur.parent_id);
    }
    return null;
}

app.put('/api/nodes/:id/move', (req, res) => {
    const { parent_id, position } = req.body;
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed('Node not found'));
    // A missing parent_id bound as NULL and moved the node to the top level;
    // the top level is `null`, said on purpose. A position past the end is the
    // end; none at all is the end too (it was the start).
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
    res.json(projectNodesStmt.all(node.project_id));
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
 * Put a topic in a new phase (at the top) or section (below it), keeping the
 * topic: its id, its lessons, cards, answers and progress stay where they are,
 * on the same row. The new row takes the topic's place among its siblings and
 * the topic becomes its first row. It is the way to go deeper under a topic
 * the learner has studied, which the doors above refuse to nest silently.
 *
 *   body: { title, add?, move? }
 *     title  the new phase's or section's name
 *     add    a topic to make in it after the wrapped one (the add door)
 *     move   a row to move in after it (the drop door); a phase or section it
 *            leaves empty goes, as with any move
 *   200: { container, nodes, removed }
 */
app.post('/api/nodes/:id/wrap', (req, res) => {
    const { title, add, move } = req.body ?? {};
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed('Node not found'));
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
        if (!moving) return res.status(400).json(keyed('Node not found'));
        if (moving.project_id !== node.project_id) return res.status(400).json(keyed('A node cannot be moved into another project'));
        // Under the wrapped topic's own line it would go under itself.
        if (lineOf(node.id).has(moving.id)) return res.status(400).json(keyed('A node cannot be moved under one of its own descendants'));
    }
    const { container, removed } = db.transaction(() => {
        // The group as it reads now, so the new row takes the topic's exact
        // place even beside a sibling on the same number (ties read by id, and
        // the new row's id is the highest).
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
        if (add !== undefined) insertTopic(node.project_id, id, add.trim(), 1);
        if (moving) {
            placeNode(moving, id, 1);
            // The group it left is numbered again: the move route leaves a gap
            // there, and the wrap's own group lost the wrapped topic too.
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
    res.json({ container, nodes: projectNodesStmt.all(node.project_id), removed });
});

/**
 * Undo a move that emptied a phase or section: bring back the row the app
 * removed (`restore`, with its id, place and name) and put the moved row back
 * in it. Only while the moved row is still where that move put it (`from`):
 * once it has moved on, its way back could empty another phase, so the undo
 * is refused instead. `parent_id` must lie in what `restore` brings back.
 *
 *   body: { parent_id, position, restore, from }
 *     restore  the phase or section the move removed (the highest one)
 *     from     where the move put the row: its parent's id, null at the top
 *   200: the course's rows, as /move answers
 */
app.post('/api/nodes/:id/undo-move', (req, res) => {
    const { parent_id, position, restore: removedId, from } = req.body ?? {};
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(req.params.id);
    if (!node) return res.status(404).json(keyed('Node not found'));
    if (!isId(parent_id) || !isId(removedId)) return res.status(400).json(apiError('parent_id and restore must be node ids.'));
    if (from !== null && !isId(from)) return res.status(400).json(apiError('from must be a node id or null.'));
    if (position !== undefined && !isPosition(position)) return res.status(400).json(keyed('Position must be a whole number, 0 or more.'));
    const notUndoable = { ...keyed('That can no longer be undone.'), code: 'not_undoable' };
    const removedRow = db.prepare('SELECT project_id, deleted_by FROM nodes WHERE id = ? /* with deleted */').get(removedId);
    // Only the row THIS node's move removed: a phase another move emptied is
    // not this Undo's to bring back.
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
    res.json(projectNodesStmt.all(node.project_id));
});

// A restored row back at its place: before the first sibling numbered at or
// after it, as its siblings may have been numbered again since it went.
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

// RESOURCES

app.get('/api/nodes/:nodeId/resources', (req, res) => {
    const resources = db.prepare('SELECT * FROM live_resources resources WHERE node_id = ? ORDER BY position').all(req.params.nodeId);
    res.json(resources);
});

// Registered BEFORE the parameterized routes below: Express matches in
// registration order, so '/api/resources/reorder' after '/api/resources/:id'
// would be captured by the :id route (id="reorder") and always fail.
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
    if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(node_id)) return res.status(404).json(keyed('Node not found'));
    // A resource URL is rendered as an href, so the scheme is checked at every
    // write path, not just on import (see server/urlSafety.js).
    const checked = sanitizeUrl(url);
    if (!checked.ok) return res.status(400).json(keyed(checked.messageKey, checked.params));
    const maxPos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 as pos FROM live_resources resources WHERE node_id = ?').get(node_id);
    const result = db.prepare('INSERT INTO resources (node_id, title, url, type, position) VALUES (?, ?, ?, ?, ?)')
        .run(node_id, title, checked.url, sanitizeResourceType(type), maxPos.pos);
    const resource = db.prepare('SELECT * FROM live_resources resources WHERE id = ?').get(result.lastInsertRowid);
    res.json(resource);
});

// A saved link's done flag is 0 or 1: a JSON boolean failed the bind as a 500,
// and "yes" was stored as sent.
const RESOURCE_DONE = new Map([[0, 0], [1, 1], [false, 0], [true, 1]]);
const resourcePositionStmt = db.prepare('UPDATE resources SET position = ? WHERE id = ?');

app.put('/api/resources/:id', (req, res) => {
    const { title, url, type, completed } = req.body;
    if (!db.prepare('SELECT 1 FROM live_resources resources WHERE id = ?').get(req.params.id)) return res.status(404).json(keyed('Resource not found'));
    if (title != null && typeof title !== 'string') return res.status(400).json(keyed('A resource title is text'));
    if (completed != null && !RESOURCE_DONE.has(completed)) return res.status(400).json(apiError('completed must be 0 or 1'));
    // COALESCE means undefined leaves the stored URL alone; only a supplied one
    // is checked (and normalized — "example.com/x" becomes an https URL).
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

app.delete('/api/resources/:id', (req, res) => {
    if (!softDelete('resources', Number(req.params.id))) return res.status(404).json(keyed('Resource not found'));
    res.json({ success: true });
});

export const nodeRoutes = app.takeRoutes();

// Resolve node ids → real titles, for the global planner's `[[open:…]]`
// markers. The model proposes an id; this decides whether it exists and what it
// is actually called, so the app never renders a topic name the model invented.
//
// It also says what the id IS (`nodeLabels`, today.js), because the
// assistant's prepared writes depend on it.
app.post('/api/nodes/labels', (req, res) => {
    res.json(nodeLabels(req.body?.ids));
});

// Curate resources for ONE topic, on demand.
//
// The counterpart to `creation_find_resources`: with per-leaf curation off at
// creation time (the pipeline's most expensive phase), this is how a topic gets
// its links — when the learner actually opens it, not for all 700 leaves up
// front. Also useful with curation ON, to top up a topic whose search came back
// thin. Appends; never removes what is already there.
app.post('/api/ai/nodes/:id/find-resources', async (req, res) => {
    const nodeId = Number(req.params.id);
    const node = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(nodeId);
    if (!node) return res.status(404).json(keyed('Node not found'));

    const project = db.prepare('SELECT name, summary FROM live_projects projects WHERE id = ?').get(node.project_id);

    // Walk up for the phase/topic titles the curator uses to disambiguate a
    // generic leaf title ("Basics" means nothing without its ancestors).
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
            node.title, node.description || '', undefined, project?.summary || '',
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
