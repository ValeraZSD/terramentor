// server/masteryCheck.js — writing one mastery check, for every surface that
// gives one: the app's gate dialog (POST /api/projects/:id/mastery/mastery-check)
// and the check an agent host draws in its own window (server/agentSittings.js).
// One body, so a check taken in Claude's window is the same evidence, the same
// pass bar and the same "written once" as one taken in the app.
import db, { NOW_ISO } from './database.js';
import { MIN_GATE_QUESTIONS, recordOnce, updateMasteryFromAttempt } from './mastery.js';
import { logAsked } from './questionLog.js';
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
        UPDATE nodes SET status = 'completed', completed_at = ${NOW_ISO}, updated_at = ${NOW_ISO}
        WHERE id IN (SELECT n.id FROM live_nodes n WHERE n.id = ? AND n.status != 'completed' AND ${WORK_LEAF})
    `);
    completeStmt.run(nodeId);
};
const topicStatus = (nodeId) => (statusStmt ??= db.prepare('SELECT status FROM live_nodes nodes WHERE id = ?')).get(nodeId)?.status;

/**
 * Record a mastery check once. `asked` names what the sitting asked
 * (`[{ quizId, index, uuid?, stem?, correct }]`), `questions` the questions as
 * shown, `review` what the learner saw and answered, and `via` where it was
 * taken when that is not the app (kept on the evidence row, never read by the
 * estimate). Returns `{ duplicate, outcome }`: the same attemptId again gets
 * the first outcome back and writes nothing.
 */
export function recordMasteryCheck({ nodeId, score, total, questions, asked, attemptId, review, unscored = null, via = null }) {
    // One check, one record: its writes are one transaction, and the same
    // attemptId sent again (a retry after a lost response) gets the first
    // result back rather than a second piece of evidence.
    return recordOnce('mastery_check', attemptId, () => {
        // The check drew a sample; remember it, so a retry and the next check
        // ask the rest of the bank rather than the same ten again.
        try { logAsked(Array.isArray(asked) ? asked : [], 'mastery_check'); }
        catch (e) { console.error('[mastery-check] failed to log asked questions:', e.message); }
        // Only the questions a verifier confirmed are proof, looked up in
        // the stored bank by what the check says it asked
        // (server/questionTrust.js). The draw never hands a stamped one
        // out; this is the backstop for a list that did not come from it.
        // Nothing checked left: no evidence, no pass, no attempt row, and
        // the check says it did not happen rather than that it was failed.
        // A check is also no check below MIN_GATE_QUESTIONS proven answers:
        // the draw holds stamped questions back, so a bank mostly
        // unconfirmed draws one or two, and judged on those, 2/2 would pass
        // and complete the topic (the completion is written with override,
        // past checkMasteryEligibility, which wants the same four).
        // Nothing is written then — the answers are still logged above, so
        // the next check asks the rest — and the check says it could not
        // be run, not that it was failed.
        // A topic that compares others draws from their banks too
        // (comparisonTopics.js), so their questions are its proof as well.
        const proven = provenSitting({
            nodeId: Number(nodeId), nodeIds: checkNodeIds(nodeId), asked: Array.isArray(asked) ? asked : null, score, total,
        });
        const { checkPass } = getGateConfig();
        if (proven.total < MIN_GATE_QUESTIONS) {
            logCheckAnswers({ nodeId, attemptId, review, unscored, evidenceId: null, counted: new Set() });
            return {
                passed: false, unproven: true, proven_total: proven.total, min_questions: MIN_GATE_QUESTIONS,
                raw_score_pct: null, pass_threshold: checkPass,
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
        // What the learner saw and answered, so the result can be opened
        // later from the day's ledger. A record, not evidence: a bad one is
        // dropped, and its failure never costs the check.
        try { saveSittingReview(result.evidence_id, review); }
        catch (e) { console.error('[mastery-check] failed to keep the review:', e.message); }
        logCheckAnswers({ nodeId, attemptId, review, unscored, evidenceId: result.evidence_id, counted: new Set((proven.items || []).map(e => e.u)) });

        // Also record the mastery check as a quiz attempt so the node's quiz no
        // longer shows "Not taken" after the learner proves mastery. Attach it
        // to the node's most recent quiz (the mastery check draws its questions
        // from there, or generated+saved one when none existed).
        try {
            const quiz = db.prepare('SELECT id FROM live_quizzes quizzes WHERE node_id = ? ORDER BY id DESC LIMIT 1').get(nodeId);
            if (quiz) {
                db.prepare('INSERT INTO quiz_attempts (quiz_id, score, total, answers) VALUES (?, ?, ?, ?)')
                    .run(quiz.id, score, total, JSON.stringify({ source: 'mastery_check' }));
            }
        } catch (e) {
            console.error('[mastery-check] failed to record quiz attempt:', e.message);
        }
        // Pass/fail is based on raw score percentage, not the BKT mastery score.
        // BKT can produce counterintuitive results (e.g. 8/10 correct → ~0.67 mastery)
        // because slip/guess probabilities and update ordering distort the mapping
        // between raw accuracy and the Bayesian posterior. We use the configured raw
        // pass threshold here, and `checkMasteryEligibility` honors the same raw
        // evidence, so a passing mastery check reliably unlocks completion.
        // Judged on the proven score, the same numbers the evidence holds.
        const passed = proven.score / proven.total >= checkPass;
        // A pass completes its topic HERE, in the transaction that records the
        // evidence, not in a second request after the result is read: the
        // result said "this topic will be marked completed" and only Continue
        // sent that write, so a window closed with the X, a killed app or a
        // shut-down PC left a passed topic open (a learner's report on
        // 1.4.0-nightly, 5 Nov 2026). No override is needed: the pass just
        // written is what the completion gate asks for.
        if (passed) completeProvenTopic(Number(nodeId));
        // pass_threshold lets the UI show the *configured* bar instead of a
        // hardcoded percentage; proven_score / proven_total are the counts
        // judged, which leave out a question the bank no longer holds.
        // `completed` is the topic's state after this check, so a surface
        // says "is marked completed" rather than offering to do it.
        return {
            ...result, passed, raw_score_pct: Math.round((proven.score / proven.total) * 100), pass_threshold: checkPass,
            proven_score: proven.score, proven_total: proven.total,
            completed: topicStatus(nodeId) === 'completed',
        };
    }, `node:${Number(nodeId)}`);
}
