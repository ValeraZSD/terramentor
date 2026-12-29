// /api/item-reports: "This is wrong" on one item (server/itemReports.js).
//
// Two callers: the item's flag and the assistant's prepared report (`surface:
// 'assistant'`). Reports are never limited or counted against the learner.
import db from '../database.js';
import * as tasks from '../tasks.js';
import {
    ReportError, fileReport, getReport, learnerFaultText, listReports, parseRef, resolveTarget,
    onlyAPicture, rewriteSource, setRewrite, undoReport, withoutOpenMockKey, writtenByRefs,
} from '../itemReports.js';
import { AttemptReusedError } from '../mastery.js';
import { generateMaterial } from '../studyMaterial.js';
import { getAISettings } from '../ai.js';
import { requestNode } from '../feedGen.js';
import { logActivity } from '../activityLog.js';
import { nodeTaskInfo, requestOrigin } from './taskStream.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, keyed } from '../clientError.js';

const app = routeTable('itemReports');

// A ReportError is a learner-facing 4xx sent as written; anything else becomes
// the fixed sentence.
const fail = (res, err) => {
    const status = err instanceof ReportError || err instanceof AttemptReusedError ? err.status : 500;
    res.status(status).json(errorBody(err, status));
};

// Questions and cards are rewritten by the model in a task; lesson parts and
// paper exercises by the feed's generator. With AI off or no model, rewriting
// is neither offered nor started: a freed slot would leave a hole in the topic.
const modelCanWrite = () => {
    const s = getAISettings();
    return !!(s.enabled && s.model);
};
const rewriteOffered = (kind, modelWritten, item) => modelCanWrite() && !(kind === 'card' && onlyAPicture(item))
    && (['question', 'lesson', 'paper'].includes(kind) || (kind === 'card' && modelWritten));

const positiveInt = (v) => {
    const n = Number(v);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
};

// Reports on a topic, project or list of refs; the drill player and the
// assistant read them.
app.get('/api/item-reports', (req, res) => {
    const nodeId = req.query.nodeId != null ? positiveInt(req.query.nodeId) : null;
    const projectId = req.query.projectId != null ? positiveInt(req.query.projectId) : null;
    if ((req.query.nodeId != null && !nodeId) || (req.query.projectId != null && !projectId)) {
        return res.status(400).json(apiError('nodeId and projectId must be positive integers'));
    }
    const refs = typeof req.query.refs === 'string' && req.query.refs
        ? req.query.refs.split(',').map(s => s.trim()).filter(r => parseRef(r)).slice(0, 100)
        : null;
    if (!nodeId && !projectId && !refs?.length) return res.status(400).json(apiError('Name a nodeId, a projectId or refs'));
    try {
        // With refs, also which a model wrote (each flag asks on mount).
        res.json({ reports: listReports({ nodeId, projectId, refs }), ...(refs?.length ? { written: writtenByRefs(refs) } : {}) });
    } catch (err) {
        fail(res, err);
    }
});

// The item a ref names, as the server holds it: shown before the learner
// presses the assistant's prepared report, never the model's retelling.
app.get('/api/item-reports/target', (req, res) => {
    const ref = typeof req.query.ref === 'string' ? req.query.ref.trim() : '';
    if (!parseRef(ref)) return res.status(400).json(apiError('ref must name one item'));
    try {
        const target = resolveTarget(ref);
        if (!target) return res.status(404).json(keyed('That item is not here any more.'));
        const [existing] = listReports({ refs: [target.ref], limit: 1 });
        res.json({
            ref: target.ref, kind: target.kind, nodeId: target.nodeId, projectId: target.projectId,
            item: withoutOpenMockKey(target.ref, target.item), report: existing || null,
            // Offered before filing: a new version of model-written items, an editor
            // for the learner's own card.
            canRewrite: rewriteOffered(target.kind, target.modelWritten, target.item),
            editable: target.kind === 'card' && !target.modelWritten,
        });
    } catch (err) {
        fail(res, err);
    }
});

// One report by number, for the assistant's undo preview. Keep it after
// /target.
app.get('/api/item-reports/:id', (req, res) => {
    const id = positiveInt(req.params.id);
    if (!id) return res.status(400).json(keyed('Invalid report id'));
    try {
        const report = getReport(id);
        if (!report) return res.status(404).json(keyed('No such report.'));
        res.json({ report });
    } catch (err) {
        fail(res, err);
    }
});

app.post('/api/item-reports', (req, res) => {
    try {
        const { report, existing } = fileReport(req.body || {});
        res.status(existing ? 200 : 201).json({ report, existing });
    } catch (err) {
        fail(res, err);
    }
});

app.delete('/api/item-reports/:id', (req, res) => {
    const id = positiveInt(req.params.id);
    if (!id) return res.status(400).json(keyed('Invalid report id'));
    try {
        res.json({ report: undoReport(id) });
    } catch (err) {
        fail(res, err);
    }
});

/**
 * Write a new version through the generators every item comes from, so through
 * the same gates. A question becomes one new bank question, a model-written
 * card one new card. A paper exercise leaves its slot; a lesson part is
 * rewritten in its own, the old text staying until the new exists.
 */
app.post('/api/item-reports/:id/rewrite', (req, res) => {
    const id = positiveInt(req.params.id);
    if (!id) return res.status(400).json(keyed('Invalid report id'));
    const src = rewriteSource(id);
    if (!src) return res.status(404).json(keyed('No such report.'));
    const { report, undo } = src;
    if (report.undoneAt) return res.status(409).json(keyed('This report was undone.'));
    if (!report.canRewrite) return res.status(400).json(keyed('This item is not rewritten: edit it instead.'));
    const info = nodeTaskInfo(report.nodeId);
    if (!info) return res.status(404).json(keyed('Its topic is not here any more.'));
    // A second press answers with what exists rather than writing another. `running`
    // counts only while its task lives: a task cancelled or cut off by a restart never
    // writes `failed`, and must not block presses.
    const state = report.rewrite?.state;
    if (state === 'running' && tasks.findByDedupeKey(`item-rewrite:${id}`)) return res.status(202).json({ report, taskId: report.rewrite.taskId ?? null });
    if (state === 'done') return res.json({ report });
    if (!modelCanWrite()) return res.status(409).json(keyed('AI is off, so a new one cannot be written now.'));

    try {
        if (report.kind === 'lesson' || report.kind === 'paper') {
            if (report.rewrite?.state !== 'requested') {
                // A lesson part stays in its slot, hidden, until the writer swaps
                // in the new text in one step (server/savedLessons.js).
                const old = undo.feedRow;
                if (old && report.kind === 'paper') db.prepare('DELETE FROM feed_items WHERE id = ? AND node_id = ? AND kind = ? AND seq = ?').run(old.id, old.node_id, old.kind, old.seq);
                setRewrite(id, { state: 'requested', at: new Date().toISOString() });
                logActivity({ area: 'feed', event: 'item.rewrite', detail: report.kind, projectId: info.projectId, nodeId: info.id });
            }
            // An unanswered question paired with the part was written from its
            // old text; drop it so the generator rewrites it. Only while the
            // slot still holds the reported part or is empty: a newer part owns
            // its question.
            const reported = report.kind === 'lesson' ? undo.feedRow : null;
            if (reported) {
                const holder = db.prepare("SELECT id FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = ?").get(reported.node_id, reported.seq);
                if (!holder || holder.id === reported.id) {
                    db.prepare("DELETE FROM feed_items WHERE node_id = ? AND kind = 'question' AND seq = ? AND status = 'ready'").run(reported.node_id, reported.seq + 1);
                }
            }
            requestNode(info.id);
            return res.json({ report: getReport(id) });
        }

        const card = report.kind === 'card';
        const fault = learnerFaultText(report);
        const origin = requestOrigin(req, {
            surface: 'topic', detail: card ? 'flashcards' : 'question', nodeId: info.id, projectId: info.projectId,
        });
        const { task, existing } = tasks.createTask({
            kind: card ? 'flashcards' : 'mastery_check',
            label: info.title,
            origin,
            nodeId: info.id,
            projectId: info.projectId,
            projectName: info.projectName,
            projectColor: info.projectColor,
            dedupeKey: `item-rewrite:${id}`,
            run: async ({ signal }) => {
                try {
                    const out = await generateMaterial(info.id, card ? 'flashcards' : 'mastery_check', {
                        questionCount: 1, cardCount: 1, priorFault: fault, signal,
                    });
                    setRewrite(id, { state: out.count > 0 ? 'done' : 'failed', at: new Date().toISOString(), count: out.count });
                    return out;
                } catch (err) {
                    if (!signal.aborted) setRewrite(id, { state: 'failed', at: new Date().toISOString() });
                    throw err;
                }
            },
        });
        if (!existing) {
            setRewrite(id, { state: 'running', taskId: task.id, at: new Date().toISOString() });
            logActivity({ area: 'feed', event: 'item.rewrite', detail: report.kind, projectId: info.projectId, nodeId: info.id });
        }
        res.status(202).json({ report: getReport(id), taskId: task.id });
    } catch (err) {
        fail(res, err);
    }
});

export const routes = app.takeRoutes();
