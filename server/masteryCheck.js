// server/masteryCheck.js — writing one mastery check, for every surface that
// gives one: the app's gate dialog (POST /api/projects/:id/mastery/mastery-check)
// and the check an agent host draws in its own window (server/agentSittings.js).
// One body, so a check taken in Claude's window is the same evidence, the same
// pass bar and the same "written once" as one taken in the app.
import db, { NOW_ISO } from './database.js';
import { answerIso, answerSql } from './answerTime.js';
import { topicOnAtlas } from './atlas.js';
import { MIN_GATE_QUESTIONS, recordOnce, updateMasteryFromAttempt } from './mastery.js';
import { logAsked, noteRetake } from './questionLog.js';
import { provenSitting } from './questionTrust.js';
import { getGateConfig } from './settingsStore.js';
import { MAX_REVIEW_ITEMS, saveSittingReview } from './sittingReview.js';
import { WORK_LEAF } from './today.js';
import { checkNodeIds } from './comparisonTopics.js';
import { logAnswers, verdictOf, readTiming, questionRefOf, HELP } from './answerLog.js';
import { measureAnswer } from './answerMeasures.js';

let banksStmt = null;
/** The stored questions of the banks the check draws on, by uuid; read once per check. */
function storedQuestions(nodeIds) {
    banksStmt ??= db.prepare('SELECT questions FROM live_quizzes quizzes WHERE node_id IN (SELECT value FROM json_each(?))');
    const byUuid = new Map();
    for (const r of banksStmt.all(JSON.stringify(nodeIds))) {
        let qs = null;
        try { qs = JSON.parse(r.questions); } catch { continue; }
        if (!Array.isArray(qs)) continue;
        for (const x of qs) if (x && typeof x.uuid === 'string' && x.uuid && !byUuid.has(x.uuid)) byUuid.set(x.uuid, x);
    }
    return byUuid;
}

/**
 * The check's answers on their rows (server/answerLog.js): `review`, the
 * answers it was judged on, then `unscored`, the ones it left out (given after
 * Explain: `reason: 'helped'`; never marked: `reason: 'unmarked'`). Format and
 * measures from the stored question; the evidence row only for an answer it
 * counted.
 */
function logCheckAnswers({ nodeId, attemptId, review, unscored, evidenceId, counted }) {
    const nodeIds = checkNodeIds(nodeId);
    const items = [
        ...(Array.isArray(review) ? review.slice(0, MAX_REVIEW_ITEMS) : []).map(r => ({ r, reason: null })),
        ...(Array.isArray(unscored) ? unscored.slice(0, MAX_REVIEW_ITEMS) : []).map(r => ({ r, reason: r?.reason === 'helped' ? 'helped' : 'unmarked' })),
    ].filter(({ r }) => r && typeof r === 'object');
    const stored = items.length ? storedQuestions(nodeIds) : new Map();
    logAnswers('mastery_check', attemptId, items.map(({ r, reason }, i) => {
        const shown = r.question && typeof r.question === 'object' ? r.question : null;
        const q = (typeof shown?.uuid === 'string' && stored.get(shown.uuid)) || null;
        const response = typeof r.answer === 'string' ? r.answer : null;
        const ref = questionRefOf(q);
        return {
            index: i,
            nodeId: Number(nodeId),
            itemRef: ref,
            format: typeof q?.type === 'string' ? q.type : null,
            response,
            verdict: verdictOf({ correct: typeof r.correct === 'boolean' ? r.correct : null, partial: r.partial === true, notMarked: reason === 'unmarked' }),
            measures: q && response != null ? measureAnswer(q, response) : null,
            ...readTiming(r.timing),
            help: reason === 'helped' ? HELP.explain : HELP.none,
            evidenceId: reason == null && evidenceId != null && ref && counted.has(q.uuid) ? evidenceId : null,
        };
    }));
}

// A pass finishes its topic: an open (or skipped) topic becomes completed, a
// completed one keeps its date. Only a topic, never a section or a note.
let completeStmt = null;
let statusStmt = null;
const completeProvenTopic = (nodeId) => {
    completeStmt ??= db.prepare(`
        UPDATE nodes SET status = 'completed', completed_at = ?, updated_at = ${NOW_ISO}
        WHERE id IN (SELECT n.id FROM live_nodes n WHERE n.id = ? AND n.status != 'completed' AND ${WORK_LEAF})
    `);
    completeStmt.run(answerIso(), nodeId);
};
const topicStatus = (nodeId) => (statusStmt ??= db.prepare('SELECT status FROM live_nodes nodes WHERE id = ?')).get(nodeId)?.status;

/**
 * Record a mastery check once. `asked` names what the sitting asked
 * (`[{ quizId, index, uuid?, stem?, correct }]`), `questions` the questions as
 * shown, `review` what the learner saw and answered, and `via` where it was
 * taken when that is not the app (kept on the evidence row, never read by the
 * estimate). Returns `{ duplicate, outcome }`: the same attemptId again gets
 * the first outcome back and writes nothing. A failed check is reported as a
 * coming retake (questionLog.js `noteRetake`), so new questions are written
 * while the learner reads what they missed.
 */
export function recordMasteryCheck({ nodeId, score, total, questions, asked, attemptId, review, unscored = null, via = null }) {
    // One transaction; the same attemptId again returns the first result rather
    // than a second piece of evidence.
    const done = recordOnce('mastery_check', attemptId, () => {
        // Remember the sample, so the next check asks the rest of the bank.
        try { logAsked(Array.isArray(asked) ? asked : [], 'mastery_check'); }
        catch (e) { console.error('[mastery-check] failed to log asked questions:', e.message); }
        // Only questions a verifier confirmed are proof
        // (server/questionTrust.js). The draw never hands out a stamped one;
        // this is the backstop for a list that did not come from it.
        // Below MIN_GATE_QUESTIONS proven answers nothing is written (no
        // evidence, pass or attempt row; the answers are still logged) and the
        // check says it could not be run, not that it was failed. Otherwise 2/2
        // on a mostly unconfirmed bank would complete the topic, and that
        // completion is written with override, past checkMasteryEligibility,
        // which wants the same minimum.
        // A topic that compares others also draws from their banks
        // (comparisonTopics.js).
        const proven = provenSitting({
            nodeId: Number(nodeId), nodeIds: checkNodeIds(nodeId), asked: Array.isArray(asked) ? asked : null, score, total,
        });
        const { checkPass } = getGateConfig();
        if (proven.total < MIN_GATE_QUESTIONS) {
            logCheckAnswers({ nodeId, attemptId, review, unscored, evidenceId: null, counted: new Set() });
            return {
                passed: false, unproven: true, proven_total: proven.total, min_questions: MIN_GATE_QUESTIONS,
                raw_score_pct: null, pass_threshold: checkPass,
                completed: topicStatus(nodeId) === 'completed',
            };
        }
        const result = updateMasteryFromAttempt(nodeId, proven.score, proven.total, 'mastery_check', {
            questions,
            type: 'mastery_check',
            ...(via ? { via } : {}),
            // Which questions, so a reported one can be taken out of this
            // check again (server/itemReports.js).
            ...(proven.items?.length ? { items: proven.items } : {}),
        });
        // A record for the day's ledger, not evidence: a bad one is dropped,
        // and its failure never costs the check.
        try { saveSittingReview(result.evidence_id, review); }
        catch (e) { console.error('[mastery-check] failed to keep the review:', e.message); }
        logCheckAnswers({ nodeId, attemptId, review, unscored, evidenceId: result.evidence_id, counted: new Set((proven.items || []).map(e => e.u)) });

        // Also recorded as an attempt on the node's most recent quiz, so the
        // quiz does not show "Not taken".
        try {
            const quiz = db.prepare('SELECT id FROM live_quizzes quizzes WHERE node_id = ? ORDER BY id DESC LIMIT 1').get(nodeId);
            if (quiz) {
                db.prepare('INSERT INTO quiz_attempts (quiz_id, score, total, answers, created_at) VALUES (?, ?, ?, ?, ?)')
                    .run(quiz.id, score, total, JSON.stringify({ source: 'mastery_check' }), answerSql());
            }
        } catch (e) {
            console.error('[mastery-check] failed to record quiz attempt:', e.message);
        }
        // Pass/fail uses the raw score percentage against the configured threshold, not
        // the BKT mastery score, whose slip/guess probabilities distort raw accuracy.
        // `checkMasteryEligibility` honors the same raw evidence, so a pass reliably
        // unlocks completion. Judged on the proven score, as the evidence holds.
        const passed = proven.score / proven.total >= checkPass;
        // A pass completes its topic here, in the transaction that records the
        // evidence, not in a later request: a window closed, an app killed or a
        // PC shut down before that request would leave a passed topic open. No
        // override is needed: the pass just written satisfies the completion
        // gate.
        const before = topicStatus(nodeId);
        if (passed) completeProvenTopic(Number(nodeId));
        const completed = topicStatus(nodeId) === 'completed';
        // The Atlas draws a topic before it is passed too; a completion fills
        // its mark in, once. Said only then, and only for a topic on the map.
        let filled = false;
        try { filled = completed && before !== 'completed' && topicOnAtlas(Number(nodeId)); }
        catch (e) { console.error('[mastery-check] failed to look the topic up on the Atlas:', e.message); }
        // pass_threshold lets the UI show the configured bar. proven_score /
        // proven_total are the counts judged (a question the bank no longer
        // holds is left out), `counted` their places in `asked`. `completed` is the topic's state after this
        // check.
        return {
            ...result, passed, raw_score_pct: Math[passed ? 'round' : 'floor']((proven.score * 100) / proven.total), pass_threshold: checkPass,
            proven_score: proven.score, proven_total: proven.total,
            ...(proven.counted ? { counted: proven.counted } : {}),
            completed, filled_on_atlas: filled,
        };
    }, `node:${Number(nodeId)}`);
    if (!done.duplicate && done.outcome?.passed === false && !done.outcome.unproven) noteRetake(nodeId);
    return done;
}
