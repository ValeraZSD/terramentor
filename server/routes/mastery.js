// Mastery: per-topic state, quiz and drill evidence, the mastery check, the daily plan.
import db from '../database.js';
import {
    ATTEMPT_ID_ERROR, AttemptReusedError, getNodeMasteryDetail, getProjectMasteryStats, readAttemptId, recordOnce, recordedOnce, updateMasteryFromAttempt,
} from '../mastery.js';
import { answerIs } from '../answerTime.js';
import { recordMasteryCheck } from '../masteryCheck.js';
import { AnswerLogError, isLogged, logAnswers, readTiming, verdictOf } from '../answerLog.js';
import { getEvidenceTrail } from '../evidenceTrail.js';
import { masteryCheckTarget } from '../today.js';
import { generateDailyPlan, getGhostQuestions } from '../dailyPlan.js';
import { getGateConfig } from '../settingsStore.js';
import { readAttempt } from './request.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, keyed } from '../clientError.js';

const app = routeTable('mastery');

app.get('/api/nodes/:nodeId/mastery', (req, res) => {
    // Checked first: reading mastery creates a row, which needs the node to
    // exist.
    if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(req.params.nodeId)) {
        return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    }
    try {
        const gate = getGateConfig();
        const detail = getNodeMasteryDetail(req.params.nodeId, { threshold: gate.threshold, checkPass: gate.checkPass });
        res.json(detail);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// What the app thinks the learner knows about one topic and the evidence
// behind it (server/evidenceTrail.js). Reads only.
app.get('/api/nodes/:nodeId/evidence', (req, res) => {
    const nodeId = Number(req.params.nodeId);
    if (!Number.isInteger(nodeId) || nodeId < 1) return res.status(400).json(keyed('Invalid node id'));
    try {
        const trail = getEvidenceTrail(nodeId, getGateConfig());
        if (!trail) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
        res.json(trail);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

app.get('/api/projects/:projectId/mastery', (req, res) => {
    try {
        const stats = getProjectMasteryStats(req.params.projectId);
        res.json(stats);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Practice-drill round, recorded as `drill` evidence: it sharpens the estimate
// and refreshes the decay timer, but the completion gate ignores drills, so a
// drill can never clear it.
/**
 * A drill's key: `drillKeyOf` in `src/components/drills/parseDrill.ts` (an
 * 8-hex-digit hash of the fence) or the flashcard drill. Anything else is
 * dropped, never stored.
 */
const DRILL_KEY = /^(?:f[0-9a-f]{8}|cards)$/;

/**
 * The round's items `[{ k, c }]` (`drillItemKey` in parseDrill.ts), so a
 * reported item can be dropped from rounds (server/itemReports.js). Kept only
 * when they match the round's score and total.
 */
const DRILL_ITEM = /^(?:i[0-9a-f]{8}|c\d{1,12})$/;
class NodeGoneError extends Error {}
function readDrillItems(raw, score, total) {
    if (!Array.isArray(raw) || raw.length !== total) return null;
    const items = [];
    for (const e of raw) {
        if (!e || typeof e.k !== 'string' || !DRILL_ITEM.test(e.k) || typeof e.c !== 'boolean') return null;
        items.push({ k: e.k, c: e.c ? 1 : 0 });
    }
    return items.filter(e => e.c).length === score ? items : null;
}

app.post('/api/nodes/:nodeId/mastery/drill', (req, res) => {
    const attempt = readAttempt(req.body);
    if (!attempt) return res.status(400).json(apiError('score and total (> 0) are required'));
    const { score, total } = attempt;
    const drillKey = typeof req.body?.drillKey === 'string' && DRILL_KEY.test(req.body.drillKey) ? req.body.drillKey : null;
    const items = drillKey ? readDrillItems(req.body?.items, score, total) : null;
    // A round resent with its first attemptId is written once (`recordOnce`).
    const attemptId = readAttemptId(req.body?.attemptId);
    if (attemptId === undefined) return res.status(400).json(apiError(ATTEMPT_ID_ERROR));
    try {
        const { outcome } = recordOnce('drill', attemptId, () => {
            // A round for a since-deleted topic is refused (404), not a retried
            // 500 on the foreign key. Checked inside the write, so an already
            // recorded round still returns its outcome.
            if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(req.params.nodeId)) throw new NodeGoneError();
            const result = updateMasteryFromAttempt(req.params.nodeId, score, total, 'drill', {
                source: 'drill', ...(drillKey ? { drillKey } : {}), ...(items ? { items } : {}),
            });
            // Each item's answer on its own row (server/answerLog.js), named by
            // the ref its flag sends. Rounds without items log nothing per
            // answer.
            if (items) {
                const responses = Array.isArray(req.body?.responses) ? req.body.responses : [];
                const timings = Array.isArray(req.body?.timings) ? req.body.timings : [];
                logAnswers('drill', attemptId, items.map((e, i) => ({
                    index: i,
                    nodeId: Number(req.params.nodeId),
                    itemRef: `drill:${Number(req.params.nodeId)}:${drillKey}:${e.k}`,
                    response: typeof responses[i] === 'string' ? responses[i] : null,
                    verdict: verdictOf({ correct: e.c === 1 }),
                    ...readTiming(timings[i]),
                    evidenceId: result.evidence_id,
                })));
            }
            return result;
        }, req.params.nodeId);
        res.json(outcome);
    } catch (err) {
        if (err instanceof NodeGoneError) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

/**
 * A widget's own attempt, sent by the host (renderWidget.ts `attempt(response,
 * measures)`). Unmarked practice: verdict `not_marked`, the widget's measures,
 * never evidence. Written once per `attemptId`.
 */
const WIDGET_BUILD = /^[0-9a-f]{8,64}$/;
app.post('/api/answer-log/widget', (req, res) => {
    const nodeId = Number(req.body?.nodeId);
    if (!Number.isInteger(nodeId) || nodeId < 1) return res.status(400).json(apiError('nodeId is required'));
    const attemptId = readAttemptId(req.body?.attemptId);
    if (!attemptId) return res.status(400).json(apiError(ATTEMPT_ID_ERROR));
    if (isLogged('widget', attemptId)) {
        answerIs('recorded');
        return res.json({ ok: true, duplicate: true });
    }
    if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(nodeId)) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
    const measures = req.body?.measures;
    if (measures != null && (typeof measures !== 'object' || Array.isArray(measures))) return res.status(400).json(apiError('measures must be an object'));
    const build = typeof req.body?.build === 'string' && WIDGET_BUILD.test(req.body.build) ? req.body.build : null;
    try {
        logAnswers('widget', attemptId, [{
            nodeId,
            format: 'widget',
            response: req.body?.response ?? null,
            verdict: verdictOf({ notMarked: true }),
            measures: measures ?? null,
            ...(build ? { knobs: { build } } : {}),
            ...readTiming(req.body?.timing),
        }]);
        answerIs('recorded');
        res.json({ ok: true });
    } catch (err) {
        if (err instanceof AnswerLogError) return res.status(400).json(apiError(err.message));
        res.status(500).json(errorBody(err));
    }
});

/**
 * The last full round of each drill on a topic, read off the evidence rows so
 * there is no second record to disagree. Last by when it was done: a round can
 * arrive after a later one (server/answerTime.js).
 */
app.get('/api/nodes/:nodeId/drill-scores', (req, res) => {
    const nodeId = Number(req.params.nodeId);
    if (!Number.isInteger(nodeId)) return res.status(400).json(keyed('Invalid node id'));
    const rows = db.prepare(`
        SELECT json_extract(metadata, '$.drillKey') AS drill_key, score, total, created_at
        FROM mastery_evidence
        WHERE node_id = ? AND evidence_type = 'drill'
          AND json_valid(metadata) AND json_extract(metadata, '$.drillKey') IS NOT NULL
        ORDER BY julianday(created_at), id
    `).all(nodeId);
    const out = {};
    for (const r of rows) out[r.drill_key] = { correct: r.score, total: r.total, at: r.created_at };
    res.json(out);
});

// No endpoint for flashcard evidence: it is written on the rating path
// (server/cardEvidence.js), so every review surface produces it and nothing
// depends on a client reporting it.

app.post('/api/projects/:projectId/mastery/mastery-check', (req, res) => {
    const { nodeId, questions, asked } = req.body || {};
    const attempt = readAttempt(req.body);
    if (!nodeId || !attempt) {
        return res.status(400).json(apiError('nodeId, score, and total are required'));
    }
    const { score, total } = attempt;
    const attemptId = readAttemptId(req.body.attemptId);
    if (attemptId === undefined) return res.status(400).json(apiError(ATTEMPT_ID_ERROR));
    try {
        // Recorded only where it could have been drawn: on a topic. A check
        // already recorded returns its outcome, whatever became of the topic.
        const target = masteryCheckTarget(nodeId);
        if (target.refused && !recordedOnce('mastery_check', attemptId, `node:${Number(nodeId)}`)) {
            return res.status(target.httpStatus).json({ ...keyed(target.refused), code: target.code });
        }
        // Write logic is in server/masteryCheck.js, shared with the agent
        // host's check.
        const { duplicate, outcome } = recordMasteryCheck({
            nodeId, score, total, questions, asked, attemptId, review: req.body.review, unscored: req.body.unscored,
        });
        res.json(duplicate ? { ...outcome, duplicate: true } : outcome);
    } catch (err) {
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

app.get('/api/projects/:projectId/daily-plan', (req, res) => {
    try {
        const plan = generateDailyPlan(req.params.projectId, getGateConfig().decayDays);
        res.json(plan);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

app.get('/api/projects/:projectId/ghost-questions', (req, res) => {
    const max = parseInt(req.query.max) || 2;
    try {
        const ghosts = getGhostQuestions(req.params.projectId, max, getGateConfig().decayDays);
        // Each question carries its quiz row: picks can span two quizzes and
        // `quizIndex` needs its row.
        res.json(ghosts.map(({ picks, ...ghost }) => ({
            ...ghost,
            questions: picks.map(p => ({ ...p.question, quizId: p.quizId, quizIndex: p.index })),
        })));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
