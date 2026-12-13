// /api/ai/quiz and /api/ai/quizzes: quiz generation, draws, attempts and answer checks.
//
// Mounted in 2 blocks (see createApp in server/app.js), because the server
// registers other areas' routes between them and Express matches in registration
// order. A new route goes in the block it belongs with.
import db from '../database.js';
import { softDelete } from '../softDelete.js';
import {
    AI_PROMPTS, checkAnswerWithAI, generateResponse, probeAiReachable,
    streamResponse,
} from '../ai.js';
import { nodeContext } from '../promptContext.js';
import {
    ATTEMPT_ID_ERROR, AttemptReusedError, MIN_GATE_QUESTIONS, readAttemptId, recordOnce, updateMasteryFromAttempt,
} from '../mastery.js';
import { masteryCheckTarget } from '../today.js';
import { normalizeCodeTests, gradeLocally } from '../answerFormats.js';
import { logAnswers, verdictOf, questionRefOf } from '../answerLog.js';
import { measureAnswer } from '../answerMeasures.js';
import {
    drawForCheck, drawFromQuiz, logAsked, MAX_CHECK_SIZE, PRACTICE_SESSION_SIZE,
} from '../questionLog.js';
import { provenSitting } from '../questionTrust.js';
import { getNodeLanguage } from '../language.js';
import { buildQuizPrompt, finalizeQuiz, vetQuiz } from '../studyMaterial.js';
import * as tasks from '../tasks.js';
import { getGateConfig } from '../settingsStore.js';
import { saveSittingReview } from '../sittingReview.js';
import { readAttempt } from './request.js';
import { attachTaskStream, nodeTaskInfo, requestOrigin } from './taskStream.js';
import { requireProject } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { KeyedError, apiError, errorBody, keyed, publicBody } from '../clientError.js';

const app = routeTable('quizzes');

// AI QUIZ

app.post('/api/ai/quiz', async (req, res) => {
    const { nodeId, questionCount = 5, questionType = 'both', includeGhosts = false } = req.body;
    let aiResponse = null;
    try {
        const { system, user, taught, manifest } = buildQuizPrompt(nodeId, questionCount, questionType, 'quiz.write');
        aiResponse = await generateResponse(user, system, [], { operation: 'questions', callId: 'quiz.write', manifest });
        const quiz = finalizeQuiz(nodeId, aiResponse, includeGhosts, { decayDays: getGateConfig().decayDays, questionType, fromLessons: !!taught });
        res.json(await vetQuiz(nodeId, quiz));
    } catch (error) {
        console.error('Quiz generation error:', error);
        res.status(500).json({
            ...publicBody(error),
            rawResponse: aiResponse
        });
    }
});

// Quiz generation as a background task. Ported from the old inline handler:
// probe first (fail fast when the model server is down), then a "warming up"
// heartbeat until the first token (a cold model swap holds the request open
// for up to a minute with zero bytes — without the phase events the client
// sees a dead-looking 0-char spinner and can't tell loading from failure).
async function runQuizGeneration({ nodeId, questionCount, questionType, includeGhosts, emit, signal }) {
    let aiResponse = '';
    let thinkingChars = 0;
    // Keep a bounded copy of the reasoning channel so that when a thinking model
    // spends its whole budget "thinking" and emits no answer, we can still show
    // the learner *something* as raw output instead of an empty box.
    let thinkingText = '';
    const THINKING_RAW_CAP = 8000;
    let firstTokenSeen = false;
    let loadingTimer = null;
    const startedAt = Date.now();
    const stopLoadingHeartbeat = () => {
        if (loadingTimer) { clearInterval(loadingTimer); loadingTimer = null; }
    };
    try {
        const reachable = await probeAiReachable({ job: 'questions' });
        if (!reachable.ok) throw new KeyedError(reachable.messageKey || reachable.error, reachable.params);

        loadingTimer = setInterval(() => {
            if (!firstTokenSeen && !signal.aborted) {
                emit({ phase: 'loading_model', waitedMs: Date.now() - startedAt });
            }
        }, 2000);

        const { system, user, taught, manifest } = buildQuizPrompt(nodeId, questionCount, questionType, 'quiz.stream');
        for await (const part of streamResponse(user, system, [], { signal, temperature: 0.35, think: true, job: 'questions', callId: 'quiz.stream', manifest })) {
            if (part && (part.type === 'content' || part.type === 'thinking') && part.content) {
                // First token of either channel means the model is loaded and
                // actively generating — drop out of the "loading model" phase.
                if (!firstTokenSeen) { firstTokenSeen = true; stopLoadingHeartbeat(); emit({ phase: 'generating' }); }
            }
            if (part && part.type === 'content' && part.content) {
                aiResponse += part.content;
                emit({ progress: aiResponse.length });
            } else if (part && part.type === 'thinking' && part.content) {
                thinkingChars += part.content.length;
                if (thinkingText.length < THINKING_RAW_CAP) thinkingText += part.content;
                emit({ thinking: thinkingChars });
            }
        }
        stopLoadingHeartbeat();
        // A reasoning model can finish having emitted only a thinking stream and no
        // answer. finalizeQuiz would then throw the opaque "No JSON array found";
        // give an actionable message and surface the reasoning as raw output.
        if (!aiResponse.trim()) {
            throw Object.assign(
                new KeyedError('The AI model returned no answer text — it may have spent its whole budget "thinking". Try again, lower the question count, or switch to a model that emits a final answer.'),
                { rawResponse: thinkingText || null }
            );
        }
        // The quiz row is saved here, server-side — so a generation whose
        // subscriber went away (modal closed, page reloaded) still lands, and
        // reopening the mastery check finds the saved questions.
        const quiz = finalizeQuiz(nodeId, aiResponse, includeGhosts, { decayDays: getGateConfig().decayDays, questionType, fromLessons: !!taught });
        // Each question now gets solved cold by a second pass. It is the most
        // expensive thing this endpoint does after the generation itself, so it
        // reports progress on the same phase channel the "warming up" heartbeat
        // uses — a silent minute here would read as a hang.
        emit({ phase: 'verifying', verified: 0, verifyTotal: quiz.questions.filter(q => !q.isGhost).length });
        return await vetQuiz(nodeId, quiz, {
            signal,
            onProgress: (verified, verifyTotal) => emit({ phase: 'verifying', verified, verifyTotal }),
        });
    } catch (error) {
        stopLoadingHeartbeat();
        if (signal.aborted) return { cancelled: true };
        console.error('Quiz generation error:', error);
        if (error.rawResponse === undefined) {
            error.rawResponse = aiResponse || thinkingText || null;
        }
        throw error;
    }
}

app.post('/api/ai/quiz/stream', (req, res) => {
    const { nodeId, questionCount = 5, questionType = 'both', includeGhosts = false, masteryCheck = false } = req.body;
    if (!nodeId) return res.status(400).json(apiError('Missing required field: nodeId'));
    const info = nodeTaskInfo(Number(nodeId));
    if (!info) return res.status(404).json(keyed('Node not found'));

    // Deduped on the node: reopening the mastery check (or quiz panel) while a
    // generation is already running REATTACHES to it — replaying progress so
    // far — instead of starting a duplicate generation.
    const quizOrigin = requestOrigin(req, {
        surface: 'topic', detail: masteryCheck ? 'mastery_check' : 'quiz',
        nodeId: Number(nodeId), projectId: info.projectId,
    });
    const { task } = tasks.createTask({
        kind: masteryCheck ? 'mastery_check' : 'quiz',
        label: info.title,
        origin: quizOrigin,
        nodeId: Number(nodeId),
        projectId: info.projectId,
        projectName: info.projectName,
        projectColor: info.projectColor,
        dedupeKey: `quiz:${nodeId}`,
        run: ({ emit, signal }) => runQuizGeneration({
            nodeId: Number(nodeId), questionCount, questionType, includeGhosts, emit, signal,
        }),
    });
    attachTaskStream(req, res, task.id);
});

app.get('/api/ai/quizzes/:nodeId', (req, res) => {
    const quizzes = db.prepare(`
        SELECT q.*,
            (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.quiz_id = q.id) as attempt_count,
            (SELECT MAX(qa.score * 100 / qa.total) FROM quiz_attempts qa WHERE qa.quiz_id = q.id) as best_score
        FROM live_quizzes q
        WHERE q.node_id = ?
        ORDER BY q.created_at DESC
    `).all(req.params.nodeId);
    res.json(quizzes.map(q => {
        try { return { ...q, questions: JSON.parse(q.questions) }; }
        catch { return { ...q, questions: [] }; }
    }));
});

/**
 * The questions a mastery check ASKS: `mastery_check_size` of them, never-asked
 * first, then least recently asked, drawn from every quiz row the node owns
 * (and, for a topic that compares others, theirs in turn: questionLog.js
 * `drawForCheck`). Empty when the node has no bank — the client generates one then and draws
 * again. Each question names where it lives (`quizId`, `index`) so the
 * submission can say which were asked; nothing about the node's other
 * questions leaves the server.
 */
app.get('/api/nodes/:nodeId/mastery-check/draw', (req, res) => {
    const nodeId = Number(req.params.nodeId);
    if (!Number.isInteger(nodeId)) return res.status(400).json(keyed('Invalid node id'));
    const target = masteryCheckTarget(nodeId);
    if (target.refused) return res.status(target.httpStatus).json({ ...keyed(target.refused), code: target.code });
    const size = getGateConfig().checkSize;
    const { bankSize, unverified, questions } = drawForCheck(nodeId, size);
    // `status` tells the check whether this is a retake: a completed topic
    // stays completed whatever the score, and is never offered Skip.
    // `unverified` counts the questions held back for want of a verdict, so an
    // empty draw from a bank that exists is not taken for "no bank" and does
    // not have another one written. `minQuestions` is the smallest check the
    // submission will judge (MIN_GATE_QUESTIONS): a draw shorter than that is
    // not started, because it could only come back unproven.
    res.json({ size, bankSize, unverified, minQuestions: MIN_GATE_QUESTIONS, status: target.status, questions: questions.map(q => ({ ...q.question, quizId: q.quizId, index: q.index })) });
});

/**
 * One practice SITTING from a saved quiz. A bank of 112 imported questions is a
 * resource to work through, not a single sitting; the sitting is
 * `PRACTICE_SESSION_SIZE` at most, by the same draw rule as the check.
 */
app.get('/api/ai/quizzes/:quizId/draw', (req, res) => {
    const quizId = Number(req.params.quizId);
    if (!Number.isInteger(quizId)) return res.status(400).json(keyed('Invalid quiz id'));
    const asked = Number.parseInt(String(req.query.size ?? ''), 10);
    const size = Number.isFinite(asked) ? Math.max(1, Math.min(MAX_CHECK_SIZE, asked)) : PRACTICE_SESSION_SIZE;
    // A PRACTICE sitting: a question no verifier confirmed is asked like the
    // whole-row sitting asks it — marked on screen, left out of the evidence
    // (provenSitting) — never held back, or a row that is all stamped would
    // have an empty sitting.
    const { nodeId, bankSize, unverified, questions } = drawFromQuiz(quizId, size, { practice: true });
    if (nodeId == null) return res.status(404).json(keyed('Quiz not found'));
    res.json({ size, bankSize, unverified, questions: questions.map(q => ({ ...q.question, index: q.index })) });
});

// One sitting's writes. Run through `recordOnce` by the route below: one
// transaction, and a sitting's attemptId sent again (a retry after a lost
// response) gets the first answer back instead of a second attempt row, a
// second piece of evidence and the same questions logged twice.
function writeQuizAttempt(req, score, total) {
    const { answers, ghostResults, asked } = req.body || {};
    // score/total cover only this quiz's *own* (non-ghost) questions, so the node's
    // recorded mastery stays an honest assessment of its own material.
    const result = db.prepare('INSERT INTO quiz_attempts (quiz_id, score, total, answers) VALUES (?, ?, ?, ?)')
        .run(req.params.quizId, score, total, JSON.stringify(answers));

    // Remember which questions this sitting asked, so the next one draws the
    // rest. A sampled sitting says so (`asked`, with the bank's own indices);
    // a whole-row sitting is every index that was answered.
    try {
        const quizId = Number(req.params.quizId);
        // Found by uuid when the sitting names one (a veto moves positions).
        const entries = Array.isArray(asked)
            ? asked.map(a => ({ quizId, index: a?.index, uuid: a?.uuid, stem: a?.stem, correct: a?.correct }))
            : Object.keys(answers || {}).map(k => ({ quizId, index: Number(k) }));
        logAsked(entries, 'quiz');
    } catch (e) {
        console.error('[quiz] failed to log asked questions:', e.message);
    }

    // PHASE 3: Update mastery score for this quiz's node
    // …counting only the questions a verifier confirmed (server/questionTrust.js):
    // the attempt row above keeps the score the learner saw, the evidence
    // leaves out any question stamped unverified, looked up in the stored bank.
    // Below MIN_GATE_QUESTIONS what is left is per-question evidence (BKT's
    // single-answer path) and cannot clear the gate's assessment clause
    // (checkMasteryEligibility), so a small proven total needs no floor here.
    const proven = provenSitting({ quizId: Number(req.params.quizId), asked, score, total, ghostResults });
    let masteryResult = null;
    try {
        const quiz = db.prepare('SELECT node_id FROM live_quizzes quizzes WHERE id = ?').get(req.params.quizId);
        if (quiz && proven.total > 0) {
            masteryResult = updateMasteryFromAttempt(quiz.node_id, proven.score, proven.total, 'quiz', {
                quiz_id: Number(req.params.quizId),
                answers,
                // Which questions, so a reported one can be taken out of this
                // sitting again (server/itemReports.js).
                ...(proven.items?.length ? { items: proven.items } : {}),
            });
            // What the learner saw and answered, so the sitting can be opened
            // later from the day's ledger (server/sittingReview.js).
            try { saveSittingReview(masteryResult.evidence_id, req.body?.review); }
            catch (e) { console.error('[quiz] failed to keep the review:', e.message); }
        }
    } catch (e) {
        console.error('[Mastery] Failed to update from quiz attempt:', e.message);
    }

    // "Remember" loop: credit each decaying topic that was reviewed via ghost
    // questions, refreshing its mastery and (crucially) its decay timer — as
    // provenSitting left them, without a review question no verifier confirmed.
    if (Array.isArray(proven.ghostResults)) {
        for (const g of proven.ghostResults) {
            try {
                if (g && g.nodeId && g.total > 0) {
                    updateMasteryFromAttempt(g.nodeId, g.score, g.total, 'quiz', {
                        quiz_id: Number(req.params.quizId),
                        ghost: true,
                        ...(Array.isArray(g.items) && g.items.length ? { items: g.items } : {}),
                    });
                }
            } catch (e) {
                console.error('[Ghost] Failed to update decaying-node mastery:', e.message);
            }
        }
    }

    logQuizAnswers(req, masteryResult?.evidence_id ?? null, proven);

    // The pass mark rides back with the result, the way the mastery check's own
    // submission already returns `pass_threshold`. Without it the results screen
    // had no way to know what "good" is and used a hardcoded 80%, so a learner
    // who raised `mastery_check_pass` to 90% scored 5 of 6, was congratulated in
    // green, and was then refused completion by the gate on the same numbers.
    return {
        id: result.lastInsertRowid, score, total, mastery: masteryResult,
        passThreshold: getGateConfig().checkPass,
    };
}

/**
 * One row per answer of the sitting (server/answerLog.js), in its write: the
 * questions it names (`asked`, in the order asked) or, for a whole-row
 * sitting, every answered index. Format, key and measures come from the
 * stored bank; a verdict the sitting did not send is the local grader's. The
 * evidence row only for a question it counted (`proven.items`), or for every
 * answer of a whole-row sitting it counted whole.
 */
function logQuizAnswers(req, evidenceId, proven) {
    const { answers, asked } = req.body || {};
    const quizId = Number(req.params.quizId);
    const row = db.prepare('SELECT node_id, questions FROM live_quizzes quizzes WHERE id = ?').get(quizId);
    if (!row) return;
    let bank = [];
    try { bank = JSON.parse(row.questions); } catch { /* no format to read */ }
    if (!Array.isArray(bank)) bank = [];
    const given = answers && typeof answers === 'object' ? answers : {};
    const counted = new Set((proven?.items || []).map(e => e?.u).filter(Boolean));
    const entries = Array.isArray(asked)
        ? asked.filter(a => a && typeof a === 'object')
        : Object.keys(given).map(k => ({ index: Number(k) }));
    logAnswers('quiz', readAttemptId(req.body?.attemptId) || null, entries.map((a, i) => {
        // A named question no longer in the bank is not the one now at its
        // position (a veto moves positions): it is left unnamed.
        const q = typeof a.uuid === 'string'
            ? bank.find(b => b?.uuid === a.uuid) || null
            : (Number.isInteger(a.index) ? bank[a.index] : null) || null;
        const response = Number.isInteger(a.index) && typeof given[a.index] === 'string' ? given[a.index] : null;
        const correct = typeof a.correct === 'boolean' ? a.correct : q && response != null ? gradeLocally(q, response) : null;
        return {
            index: i,
            nodeId: row.node_id,
            itemRef: questionRefOf(q),
            format: typeof q?.type === 'string' ? q.type : null,
            response,
            verdict: verdictOf({ correct: typeof correct === 'boolean' ? correct : null }),
            measures: q && response != null ? measureAnswer(q, response) : null,
            evidenceId: evidenceId == null ? null
                : Array.isArray(asked) ? (q && counted.has(q.uuid) ? evidenceId : null)
                : evidenceId,
        };
    }));
}

app.post('/api/ai/quizzes/:quizId/attempt', (req, res) => {
    const attempt = readAttempt(req.body);
    if (!attempt) {
        return res.status(400).json(apiError('score and total must be integers with 0 <= score <= total'));
    }
    const attemptId = readAttemptId(req.body.attemptId);
    if (attemptId === undefined) return res.status(400).json(apiError(ATTEMPT_ID_ERROR));
    try {
        const { duplicate, outcome } = recordOnce('quiz', attemptId, () => writeQuizAttempt(req, attempt.score, attempt.total),
            `quiz:${Number(req.params.quizId)}`);
        res.json(duplicate ? { ...outcome, duplicate: true } : outcome);
    } catch (err) {
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

app.delete('/api/ai/quizzes/:quizId', (req, res) => {
    if (!softDelete('quizzes', Number(req.params.quizId))) return res.status(404).json(keyed('Quiz not found'));
    res.json({ success: true });
});

// AI ANSWER CHECK

// Teach one missed question, in place. Blocking JSON (like check-answer, and
// unlike the streaming tutor) because it is a short, single-shot explanation
// the learner requested from a results screen — and because it must NOT land in
// the node's tutor chat history, which streamChat would do.
app.post('/api/ai/explain-question', async (req, res) => {
    const { nodeId, question, correctAnswer, userAnswer } = req.body;
    if (!question) return res.status(400).json(apiError('question is required'));
    try {
        const node = nodeId ? db.prepare('SELECT title FROM live_nodes nodes WHERE id = ?').get(nodeId) : null;
        const { text: context, manifest } = nodeId ? nodeContext(nodeId, { call: 'explain.question', lessons: true }) : { text: '', manifest: [] };
        const { system, user } = AI_PROMPTS.explain_question(
            node?.title || 'this topic',
            context,
            question,
            correctAnswer || '',
            userAnswer || ''
        );
        const explanation = await generateResponse(user, system, [], { operation: 'explain', callId: 'explain.question', manifest });
        if (!explanation || !explanation.trim()) {
            return res.status(502).json(keyed('The model returned an empty explanation. Try again.'));
        }
        res.json({ explanation: explanation.trim() });
    } catch (error) {
        console.error('Explain question error:', error);
        res.status(500).json(errorBody(error));
    }
});

// What a piece of a course's text means, on the learner's press after selecting
// it (src/components/SelectionExplain.tsx). Blocking and stored nowhere, for
// the same reasons as explain-question: one short answer, never a chat turn.
// The client sends the selection, the sentence around it and the text it sits
// in (a lesson part, an answered question, a topic's text, a card: `kind`),
// each bounded here as they are there (src/utils/lessonSelection.ts).
// The course, its languages, the learner's profile and the topic's place come
// from the library (nodeContext), so the answer fits this learner and this
// lesson rather than the sentence alone. A one-to-three-sentence answer reads
// at most its contract row's `context` of it (promptContract.js
// 'explain.selection'), cut piece by piece in a fixed order, so a long
// profile or Overview never pushes the topic's own lines out.
export const EXPLAIN_SELECTION_MAX = 300;
export const EXPLAIN_SENTENCE_MAX = 600;
export const EXPLAIN_PART_MAX = 4000;
// What the text around the selection is (the client's `EXPLAIN_KINDS`): the
// prompt names it, so a question's answer and feedback are read as that and
// not as a lesson. Anything else is a lesson part, as before kinds existed.
export const EXPLAIN_KINDS = ['lesson', 'question', 'text', 'card'];
app.post('/api/ai/explain-selection', async (req, res) => {
    const squash = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const text = squash(req.body?.text);
    const nodeId = Number(req.body?.nodeId);
    if (!Number.isInteger(nodeId) || nodeId <= 0) return res.status(400).json(apiError('nodeId is required'));
    if (!text) return res.status(400).json(keyed('Select some text to explain.'));
    if (text.length > EXPLAIN_SELECTION_MAX) {
        return res.status(400).json(keyed('Select at most {{max}} characters to explain.', { max: EXPLAIN_SELECTION_MAX }));
    }
    const node = db.prepare('SELECT title FROM live_nodes nodes WHERE id = ?').get(nodeId);
    if (!node) return res.status(404).json(keyed('That topic does not exist.'));
    const sentence = squash(req.body?.sentence).slice(0, EXPLAIN_SENTENCE_MAX) || text;
    // A part longer than the cap keeps the stretch around the sentence, or
    // around the selection itself when the sentence was cut and does not occur
    // in the part word for word. Searched in the squashed part, cut only at a
    // megabyte (far past any lesson part; squashing a 25 MB body would hold the
    // server for a second), so a selection far down a long part is found.
    // A question not answered yet (a card not turned): the selected words and
    // their sentence only, never its options or the rest of it, whatever the
    // client sent, and the prompt says not to answer it.
    const unanswered = req.body?.unanswered === true;
    const whole = unanswered ? '' : squash(typeof req.body?.part === 'string' ? req.body.part.slice(0, EXPLAIN_PART_MAX * 256) : '');
    const found = whole.indexOf(sentence);
    const at = Math.max(0, found >= 0 ? found : whole.indexOf(text));
    const from = Math.min(Math.max(0, at - Math.floor(EXPLAIN_PART_MAX / 2)), Math.max(0, whole.length - EXPLAIN_PART_MAX));
    const part = whole.slice(from, from + EXPLAIN_PART_MAX);
    const kind = EXPLAIN_KINDS.includes(req.body?.kind) ? req.body.kind : 'lesson';
    try {
        const { text: context, manifest } = nodeContext(nodeId, { call: 'explain.selection', completedTopics: true });
        const { system, user } = AI_PROMPTS.explain_selection(node.title, text, sentence, getNodeLanguage(nodeId), { context, part, kind, unanswered });
        const explanation = await generateResponse(user, system, [], { operation: 'explain', job: 'conversation', callId: 'explain.selection', manifest });
        if (!explanation || !explanation.trim()) {
            return res.status(502).json(keyed('The model returned an empty explanation. Try again.'));
        }
        res.json({ explanation: explanation.trim() });
    } catch (error) {
        console.error('Explain selection error:', error);
        res.status(500).json(errorBody(error));
    }
});

app.post('/api/ai/check-answer', async (req, res) => {
    const { question, correctAnswer, userAnswer, format, language, testsForm, nodeId, tests } = req.body;
    if (!question || !correctAnswer || !userAnswer) {
        return res.status(400).json(apiError('Missing required fields'));
    }
    try {
        // `format` says what the checker is reading: code is judged on
        // behaviour, prose on meaning. Anything else is graded as prose.
        // `testsForm` (the client's `formTested`) makes the form count too,
        // judged in the language of the topic's course; only the boolean.
        // `nodeId` names that course, whose language every explanation is
        // written in.
        // `tests` (a code task's own inputs) are read through the limits a
        // stored question's are, so a request cannot grow the prompt.
        const form = testsForm === true;
        const topic = Number(nodeId);
        const code = format === 'code';
        const result = await checkAnswerWithAI(question, correctAnswer, userAnswer, {
            format: code ? 'code' : 'short_answer',
            tests: code ? normalizeCodeTests(tests) : [],
            language: typeof language === 'string' ? language.slice(0, 24) : '',
            testsForm: form,
            lang: Number.isInteger(topic) && topic > 0 ? getNodeLanguage(topic) : null,
        });
        res.json(result);
    } catch (error) {
        console.error('Answer check error:', error);
        res.status(500).json(errorBody(error));
    }
});

export const quizRoutes = app.takeRoutes();

// PROJECT-LEVEL QUIZ ENDPOINT

app.get('/api/projects/:projectId/quizzes', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;

    try {
        const quizzes = db.prepare(`
            SELECT q.*,
                n.title as node_title,
                (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.quiz_id = q.id) as attempt_count,
                (SELECT MAX(qa.score * 100 / qa.total) FROM quiz_attempts qa WHERE qa.quiz_id = q.id) as best_score,
                (SELECT ROUND(AVG(qa.score * 100.0 / qa.total)) FROM quiz_attempts qa WHERE qa.quiz_id = q.id) as avg_score
            FROM live_quizzes q
            JOIN live_nodes n ON n.id = q.node_id
            WHERE n.project_id = ?
            ORDER BY q.created_at DESC
        `).all(projectId);

        res.json(quizzes.map(q => {
            try { return { ...q, questions: JSON.parse(q.questions) }; }
            catch { return { ...q, questions: [] }; }
        }));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const projectQuizRoutes = app.takeRoutes();
