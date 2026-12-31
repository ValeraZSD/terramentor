// Mastery checks and card reviews that an agent host draws in its own window
// (MCP App views in mcp/views/, served by /api/agent/check/* and
// /api/agent/review/*). A host with no views gets the check as one form
// (mcp/checkForm.js) on the same sitting.
//
// The host's model never answers: questions, cards and answers travel only
// between the learner's view (or form) and this server. Once a check is graded,
// the model is told the score and each missed question
// (server/checkFeedback.js); nothing of a check still open.
//
// - Questions leave without their key (`correct_answer`, `accept`,
//   `distractors`, explanation) until the whole check is submitted.
// - Grading is `gradeLocally`, else `checkAnswerWithAI`. The write is
//   `recordMasteryCheck` under one attempt id per sitting, so a second submit
//   gets the first outcome.
// - A card is rated by the app's scheduler and written by `writeCard`, once per
//   presentation (`recordOnce`).
//
// A sitting lives in this process, named by a random token passed in a tool
// result's `_meta` or a form round's `requestState`, never in text the model
// reads. A restart ends it.

import { randomBytes } from 'node:crypto';
import db from './database.js';
import { masteryCheckTarget } from './today.js';
import { drawForCheck } from './questionLog.js';
import { getGateConfig, getSetting } from './settingsStore.js';
import { formTested, gradeLocally, hasUsableKey, normalizeCodeTests, sameTyped } from './answerFormats.js';
import { getNodeLanguage } from './language.js';
import { missedOf, missedText, shownAnswer, shownKey } from './checkFeedback.js';
import { checkAnswerWithAI, graderUnreached } from './ai.js';
import { MIN_GATE_QUESTIONS, recordOnce } from './mastery.js';
import { recordMasteryCheck } from './masteryCheck.js';
import { getRetention, globalStudyQueue, studyQueue } from './decks.js';
import { ambiguousProjectText, findProject } from './projectState.js';
import { writeCard } from './cardWrite.js';
import { noTopicText, topicFor } from './agentReads.js';
import {
    computeNextInterval, computeSrsUpdate, configureSrs, plainStep, requeueAt, srsSnapshot,
} from '../src/utils/srs.ts';
import { stripCardMarkup } from '../src/utils/cardText.ts';

/** A sitting nobody touched for this long is gone. */
export const SITTING_IDLE_MS = 2 * 60 * 60 * 1000;
/** At most this many open at once; the longest idle goes first. */
const MAX_SITTINGS = 64;
/** A review session holds at most this many cards. */
const MAX_SESSION_CARDS = 200;
/** useReviewQueue's learn-ahead: a card coming back within this is served now rather than waited for. */
const LEARN_AHEAD_MS = 20 * 60_000;
const ANSWER_CHARS = 20_000;
const TEXT_CHARS = 8_000;
const RATINGS = ['again', 'hard', 'good', 'easy'];

/** A refusal written for the learner: the route sends its message with its status. */
export class SittingError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const sittings = new Map();

const newToken = () => randomBytes(24).toString('base64url');
/** An attempt id `readAttemptId` accepts: base64url is A-Z, a-z, 0-9, - and _. */
const newAttemptId = () => randomBytes(12).toString('base64url');

function sweep(now) {
    for (const [token, s] of sittings) if (now - s.touched > SITTING_IDLE_MS) sittings.delete(token);
    while (sittings.size >= MAX_SITTINGS) {
        let oldest = null;
        for (const [token, s] of sittings) if (!oldest || s.touched < sittings.get(oldest).touched) oldest = token;
        sittings.delete(oldest);
    }
}

function open(sitting) {
    const now = Date.now();
    sweep(now);
    const token = newToken();
    sittings.set(token, { ...sitting, touched: now });
    return token;
}

function find(token, kind) {
    const s = typeof token === 'string' && token.length <= 64 ? sittings.get(token) : null;
    if (!s || s.kind !== kind || Date.now() - s.touched > SITTING_IDLE_MS) {
        throw new SittingError(404, kind === 'check'
            ? 'This mastery check has ended. Ask for a new one.'
            : 'This review session has ended. Ask for a new one.');
    }
    s.touched = Date.now();
    return s;
}

/**
 * Whether a check on this topic is open (drawn, not graded). A retake can draw
 * questions the last check missed, so while one is open nothing reads the last
 * check's keys back to the agent. `except` is the asking sitting.
 */
export function checkOpenOn(nodeId, except = null) {
    const now = Date.now();
    for (const s of sittings.values()) {
        if (s !== except && s.kind === 'check' && s.nodeId === Number(nodeId) && !s.result && now - s.touched <= SITTING_IDLE_MS) return true;
    }
    return false;
}

/** What the agent is told in place of the missed questions while another check on the topic is open. */
const HELD_MISSED = 'Another mastery check on this topic is open, so the questions missed are not shown. Once none is open, get_mastery shows the missed questions of the newest graded check, which is the other one if it is graded.';

/** What the agent is told about answers the checker gave no verdict on. */
const UNMARKED_TEXT = (n) => `${n === 1 ? '1 answer was' : `${n} answers were`} not marked: Terramentor's AI model could not be reached to judge `
    + `${n === 1 ? 'it' : 'them'}, so ${n === 1 ? 'it is' : 'they are'} left out of the score and the total, and a later check may ask ${n === 1 ? 'it' : 'them'} again.`;

/** Forget every sitting (the gates, between cases). */
export function closeAllSittings() {
    sittings.clear();
}

/** The interface language the learner chose in the app, so the view speaks it; null = follow the host. */
function uiLanguage() {
    const v = String(getSetting('ui_language', '') || '').trim();
    return v && v !== 'auto' ? v.slice(0, 16) : null;
}

const text = (v, cap = TEXT_CHARS) => (typeof v === 'string' ? v.slice(0, cap) : '');
const strings = (v, cap = 2000) => (Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, 24).map(x => x.slice(0, cap)) : []);

/**
 * A question as the view may hold it before submit: only what the learner
 * needs, nothing that tells the answer. A WHITELIST: a new question field stays
 * on the server until added here. Items and pieces are served as stored, never
 * in key order (`servedInKeyOrder`). Media questions never get here
 * (`startCheck`).
 */
export function publicQuestion(q, n) {
    const out = { n, type: text(q.type, 40) || 'multiple_choice', question: text(q.question) };
    const options = strings(q.options);
    if (out.type === 'multiple_choice' && options.length) out.options = options;
    if (out.type === 'sequence') out.items = strings(q.items);
    if (out.type === 'assemble') {
        out.template = text(q.template);
        out.tokens = strings(q.tokens, 200);
        if (q.reuse === true) out.reuse = true;
    }
    if (out.type === 'numeric' && text(q.unit, 40)) out.unit = text(q.unit, 40);
    if (out.type === 'code') {
        if (text(q.language, 24)) out.language = text(q.language, 24);
        if (text(q.starter)) out.starter = text(q.starter);
    }
    return out;
}

/** A question that shows a picture or plays a sound (`QuizQuestion.media`, `sanitizeQuestionMedia`). */
const questionHasMedia = (q) => (Array.isArray(q?.media) ? q.media.length > 0 : !!q?.media);

/** An untouched input's answer (`defaultAnswer` in src/components/answer/formats.ts): an ordering as served, anything else nothing. */
const defaultAnswer = (q) => (q.type === 'sequence' ? JSON.stringify(Array.isArray(q.items) ? q.items : []) : '');

/**
 * One answer graded the way every question surface grades it
 * (`gradeAnswer` in src/utils/grading.ts): closed formats here by local match,
 * open ones through the checker. When the checker gives no verdict, a bare
 * match is still right and anything else is `unmarked` (left out of the
 * check). Unanswered is wrong. A view's untouched ordering is the
 * order it shows; a form has no such order, so an ordering left blank there
 * is blank, and the agent is told so rather than shown an order nobody gave.
 */
async function gradeOne(q, raw, { form = false, forgiveSpelling = false, nodeId = null } = {}) {
    const answer = typeof raw === 'string' && raw.trim() ? raw.slice(0, ANSWER_CHARS) : (form ? '' : defaultAnswer(q));
    if (!answer.trim()) return { correct: false, answer, explanation: text(q.explanation) };
    const local = gradeLocally(q, answer, { forgiveSpelling });
    if (local !== null) return { correct: local, answer, explanation: text(q.explanation) };
    // A task that tests form is marked on it, in the course's language.
    const testsForm = formTested(q);
    try {
        const res = await checkAnswerWithAI(q.question, String(q.correct_answer ?? ''), answer, {
            format: q.type === 'code' ? 'code' : 'short_answer',
            language: text(q.language, 24),
            tests: q.type === 'code' ? normalizeCodeTests(q.tests) : [],
            testsForm,
            lang: getNodeLanguage(nodeId),
        });
        if (graderUnreached(res) && !res.correct) return { correct: false, unmarked: true, answer, explanation: '' };
        return { correct: !!res?.correct, answer, explanation: text(res?.explanation) || text(q.explanation) };
    } catch {
        // A form task: every letter counts, capitals and punctuation do not,
        // as in checkAnswerWithAI's own fallback. Only a match is a verdict.
        const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
        return (testsForm ? sameTyped(q.correct_answer, answer) : norm(answer) === norm(q.correct_answer))
            ? { correct: true, answer, explanation: text(q.explanation) }
            : { correct: false, unmarked: true, answer, explanation: '' };
    }
}

function checkState(s) {
    const { checkPass } = getGateConfig();
    return {
        kind: 'check',
        topic: { id: s.nodeId, title: s.title, projectId: s.projectId, project: s.projectName },
        questions: s.questions.map((d, i) => publicQuestion(d.question, i + 1)),
        passPct: Math.round(checkPass * 100),
        topicCompleted: s.wasCompleted,
        // Another check on the topic still open may ask these questions again.
        ...(s.result ? {
            result: checkOpenOn(s.nodeId, s) ? { ...s.result, missed: [], missedText: HELD_MISSED, missedHeld: true } : s.result,
        } : {}),
    };
}

/** A topic that may take a mastery check, or the refusal the app's own check would give. */
function checkable(topic) {
    const node = topicFor(topic);
    if (!node) throw new SittingError(404, noTopicText(topic));
    const target = masteryCheckTarget(node.id);
    if (target.refused) throw new SittingError(target.httpStatus || 400, target.refused);
    return { node, target };
}

/** Where a topic's check is, opening nothing: what a host that draws no views links to. */
export function checkTarget(topic) {
    const { node } = checkable(topic);
    return { nodeId: node.id, projectId: node.project_id, title: node.title, projectName: node.project_name };
}

/**
 * Open a mastery check on a topic (nodeId or title). Returns `{ token, text,
 * ...state }`, or `{ token: null, text }` when too few checked questions exist.
 * `form`: taken in a host form (mcp/checkForm.js) with no field for code
 * answers, so code questions are skipped like media ones.
 */
export function startCheck({ topic, form = false }) {
    const { node, target } = checkable(topic);
    const { checkSize } = getGateConfig();
    // The app's draw, whole bank, so an unusable question is skipped for the
    // next, leaving no gap. Media questions are unusable: the view loads
    // nothing outside its document, and a question the learner cannot fully see
    // must not cost a point.
    const usable = drawForCheck(node.id, Number.MAX_SAFE_INTEGER).questions
        .filter(d => hasUsableKey(d.question) && !(form && d.question.type === 'code'));
    const questions = usable.filter(d => !questionHasMedia(d.question)).slice(0, checkSize);
    const where = { nodeId: node.id, projectId: node.project_id, title: node.title, projectName: node.project_name };
    if (questions.length < MIN_GATE_QUESTIONS) {
        const withMedia = usable.length - usable.filter(d => !questionHasMedia(d.question)).length;
        return {
            token: null, ...where,
            text: withMedia && usable.length >= MIN_GATE_QUESTIONS
                ? `"${node.title}" has ${usable.length} checked questions, but ${withMedia} of them show a picture or play a sound, which only `
                    + `Terramentor can, and a mastery check needs ${MIN_GATE_QUESTIONS} without one here. Take this topic's mastery check in Terramentor.`
                : `"${node.title}" has ${questions.length ? `only ${questions.length} checked question${questions.length === 1 ? '' : 's'}` : 'no checked questions'} `
                    + `${form ? 'a form can ask (a code question needs Terramentor\'s editor) ' : ''}yet, `
                    + `and a mastery check needs ${MIN_GATE_QUESTIONS}. Opening the topic's mastery check in Terramentor writes them.`,
        };
    }
    const token = open({
        kind: 'check', ...where, questions, attemptId: newAttemptId(), form: form === true,
        wasCompleted: target.status === 'completed', result: null, grading: null,
    });
    // The questions are not in this answer: it reaches the host's model, and
    // the view fetches them with the token (checkQuestions).
    return {
        token, ...where, count: questions.length, language: uiLanguage(),
        text: `A mastery check of ${questions.length} questions on "${node.title}" is open for the learner in the view. `
            + 'Its questions are not shown to you while it is open, and you must not try to answer them: the learner answers in the view, '
            + 'Terramentor grades the answers and records the result. Wait for the learner to finish. Once it is graded the view passes '
            + 'on the score and each question the learner missed, with the answer given and the right one, if this host gives a '
            + 'view\'s updates to you; get_mastery shows the same either way.',
    };
}

/**
 * Close a check nobody will submit (a form the learner declined or
 * cancelled). A graded check stays, so a retry of its submit gets its result.
 */
export function closeCheck(token) {
    const s = find(token, 'check');
    const closed = !s.result && !s.grading;
    if (closed) sittings.delete(token);
    return { closed, recorded: !!s.result, nodeId: s.nodeId, title: s.title };
}

export function checkQuestions(token) {
    return checkState(find(token, 'check'));
}

/**
 * Grade and record the whole check. `answers[i]` is the answer to question
 * i + 1 as its input encodes it (an ordering and an assembly as JSON). A
 * second submit, or one racing the first, gets the first result.
 */
export async function submitCheck(token, answers) {
    const s = find(token, 'check');
    if (s.result) return { ...checkState(s), duplicate: true };
    if (!Array.isArray(answers) || answers.length !== s.questions.length
        || answers.some(a => a != null && typeof a !== 'string')) {
        throw new SittingError(400, `Send one answer per question (${s.questions.length}).`);
    }
    if (!s.grading) {
        s.grading = (async () => {
            // One answer at a time, as the app's own check grades: a burst of
            // checker calls meets a provider's rate limit, and a fallback
            // verdict there counts a right answer as wrong.
            const graded = [];
            // Read once: one sitting is graded under one setting.
            const forgiveSpelling = getSetting('forgive_spelling', 'off') === 'on';
            for (const [i, d] of s.questions.entries()) graded.push(await gradeOne(d.question, answers[i], { form: s.form, forgiveSpelling, nodeId: s.nodeId }));
            // An answer the checker gave no verdict on is out of the check, as
            // a reported question is in the app's own: not scored, not
            // counted, not recorded as asked (so the next check may ask it).
            const marked = s.questions.flatMap((d, i) => (graded[i].unmarked ? [] : [i]));
            const unmarked = s.questions.length - marked.length;
            const score = marked.filter(i => graded[i].correct).length;
            const total = marked.length;
            const asked = marked.map((i) => {
                const d = s.questions[i];
                return {
                    quizId: d.quizId, index: d.index,
                    ...(typeof d.question.uuid === 'string' && d.question.uuid ? { uuid: d.question.uuid } : { stem: d.question.question }),
                    correct: graded[i].correct,
                };
            });
            const review = marked.map(i => ({
                question: s.questions[i].question, answer: graded[i].answer, correct: graded[i].correct,
                ...(graded[i].explanation ? { explanation: graded[i].explanation } : {}),
            }));
            const { outcome } = recordMasteryCheck({
                nodeId: s.nodeId, score, total, questions: marked.map(i => s.questions[i].question), asked,
                attemptId: s.attemptId, review, via: s.form ? 'agent_form' : 'agent_view',
            });
            // A judged check shows the counts it was judged on: a question
            // reported while the answers were graded leaves the bank, and a
            // raw 4/5 beside a proven 3/4 that failed would contradict itself.
            // An unproven check judged nothing, so it keeps the raw counts.
            const judged = !outcome.unproven && Number.isInteger(outcome.proven_total) && outcome.proven_total > 0;
            // An unmarked answer is listed without the key: the question was
            // not counted, and a later check may ask it again.
            const items = s.questions.map((d, i) => (graded[i].unmarked ? {
                n: i + 1,
                question: text(d.question.question),
                correct: false,
                unmarked: true,
                answer: shownAnswer(d.question, graded[i].answer),
            } : {
                n: i + 1,
                question: text(d.question.question),
                correct: graded[i].correct,
                answer: shownAnswer(d.question, graded[i].answer),
                correctAnswer: shownKey(d.question),
                explanation: graded[i].explanation,
            }));
            // The host's model is told each missed question with the answer
            // given and the right one. Unproven checks and unmarked answers
            // tell none.
            const missed = outcome.unproven ? [] : missedOf(items.filter(it => !it.unmarked));
            s.result = {
                score: judged ? outcome.proven_score : score,
                total: judged ? outcome.proven_total : total,
                passed: !!outcome.passed,
                unproven: !!outcome.unproven,
                // `tooFewMarked`: unmarked answers are why it could not count; an
                // unproven check with enough marked answers is unproven for its
                // unconfirmed questions instead.
                ...(unmarked ? { unmarked, unmarkedText: UNMARKED_TEXT(unmarked), minimum: MIN_GATE_QUESTIONS, tooFewMarked: total < MIN_GATE_QUESTIONS } : {}),
                ...(outcome.unproven ? { proven: Number(outcome.proven_total) || 0 } : {}),
                passPct: Math.round((outcome.pass_threshold ?? getGateConfig().checkPass) * 100),
                items,
                missed,
                missedText: missedText(missed),
                // The pass completed the topic in the same write that recorded it.
                completed: !!outcome.passed && outcome.completed === true,
            };
        })().finally(() => { s.grading = null; });
    }
    await s.grading;
    return checkState(s);
}

/**
 * The pass already completed the topic (server/masteryCheck.js). A view offers
 * Continue only when it did not; then completion is the app's PUT
 * /api/nodes/:id. This only says whether the sitting earned it.
 */
export function checkCompletion(token) {
    const s = find(token, 'check');
    if (!s.result?.passed) throw new SittingError(409, 'Only a passed mastery check marks its topic completed.');
    // `completed`: the pass already completed the topic, so the caller writes
    // nothing (a second write would overwrite a later status such as a skip).
    // `status` is the topic's status now.
    const status = (topicStatusStmt ??= db.prepare('SELECT status FROM live_nodes nodes WHERE id = ?')).get(s.nodeId)?.status ?? null;
    return { nodeId: s.nodeId, projectId: s.projectId, completed: s.result.completed === true, status };
}
let topicStatusStmt;

/** The view says the completion landed, so a re-mounted view does not offer it again. */
export function markCheckCompleted(token) {
    const s = find(token, 'check');
    if (s.result?.passed) s.result.completed = true;
    return checkState(s);
}

/** The scheduler on the learner's fitted weights, as the app's store configures it on every settings load. */
function configureScheduler() {
    let w = null;
    try { w = JSON.parse(getSetting('fsrs_params', 'null')); } catch { w = null; }
    configureSrs({ w: Array.isArray(w) ? w : null });
}

/** A card's text without its markup (a ruby's base, a link's label): the view draws plain text. */
const plain = (v) => {
    const s = text(v);
    try { return stripCardMarkup(s); } catch { return s; }
};

const hasMedia = (card) => {
    if (!card.media) return false;
    try { const m = JSON.parse(card.media); return Array.isArray(m) ? m.length > 0 : !!m; } catch { return false; }
};

function cardFront(card, presentationId) {
    return {
        presentationId,
        cardId: card.id,
        front: plain(card.front),
        ...(card.extra_front ? { extraFront: plain(card.extra_front) } : {}),
        topic: text(card.node_title, 200),
        project: text(card.project_name, 200),
        ...(hasMedia(card) ? { hasMedia: true } : {}),
    };
}

// Prepared on first use and kept, never at import.
let cardRowStatement = null;
const cardRow = (id) => (cardRowStatement ??= db.prepare(`
    SELECT f.*, n.title AS node_title, n.project_id, p.name AS project_name
    FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id JOIN live_projects p ON p.id = n.project_id
    WHERE f.id = ?
`)).get(id);

/**
 * An interval as `{ unit, n }`, which the view says in the learner's language,
 * and as plain words: a view of another version of the app prints those as they are.
 */
function gapBothWays(days) {
    const gap = plainStep(days);
    return { gap, words: `${gap.n} ${gap.n === 1 ? gap.unit.slice(0, -1) : gap.unit}` };
}

/**
 * Session counts; `undoable` is the presentationId `reviewUndo` wants, or null
 * when none. `reviewed` is how far the session is; a card deleted on the way is
 * behind the learner but was not reviewed, so what is said counts `finished`.
 */
function reviewCounts(s) {
    return {
        total: s.queue.length, reviewed: s.reviewed.size, finished: s.reviewed.size - s.gone.size, comingBack: s.pending.size, rated: s.ratedCount,
        undoable: s.undo.length ? s.undo[s.undo.length - 1].presentationId : null,
    };
}

/** The next card by useReviewQueue's order: a returning card whose time has come, then the next unseen, then one coming back within the learn-ahead. */
function nextIndex(s, now, anyway) {
    let due = null;
    for (const [i, at] of s.pending) if (at <= now && (due === null || at < s.pending.get(due))) due = i;
    if (due !== null) return due;
    for (let i = 0; i < s.queue.length; i++) if (!s.reviewed.has(i) && !s.pending.has(i)) return i;
    let soonest = null;
    for (const [i, at] of s.pending) if (soonest === null || at < s.pending.get(soonest)) soonest = i;
    if (soonest !== null && (anyway || s.pending.get(soonest) - now <= LEARN_AHEAD_MS)) return soonest;
    return null;
}

function scopeName(s) {
    return s.projectName ? `"${s.projectName}"` : 'every active project';
}

/** The project a review is for (null = every active one) and its queue: reviews owed, then the day's new cards. */
function reviewScope(project) {
    let scope = null;
    const ref = String(project ?? '').trim();
    if (ref) {
        const { project: found, candidates } = findProject(ref);
        if (candidates.length) throw new SittingError(400, ambiguousProjectText(ref, candidates));
        if (!found) throw new SittingError(404, `There is no project matching "${ref.slice(0, 120)}". Use project_state for the learner's projects.`);
        scope = found;
    }
    // Cards that ask with a picture stay in the app: the view draws none, and a
    // photo card's only words are its answer (server/photoCards.js). Left out
    // before new cards are counted, so they never displace the course's own.
    const { reviews, fresh } = scope ? studyQueue(scope.id, { photoCards: false }) : globalStudyQueue({ photoCards: false });
    const queue = [...reviews, ...fresh].slice(0, MAX_SESSION_CARDS).map(c => c.id);
    return { scope, queue, where: { projectId: scope?.id ?? null, projectName: scope?.name ?? null } };
}

/** How many cards a review would hold, opening nothing: what a host that draws no views says. */
export function reviewTarget(project) {
    const { queue, where } = reviewScope(project);
    return { ...where, count: queue.length };
}

export function startReview({ project = '' }) {
    const { scope, queue, where } = reviewScope(project);
    if (!queue.length) {
        return { token: null, ...where, text: `No cards are due in ${scope ? `"${scope.name}"` : 'any active project'} right now.` };
    }
    const token = open({
        kind: 'review', ...where, queue, reviewed: new Set(), gone: new Set(), pending: new Map(),
        current: null, undo: [], undone: new Map(), rated: new Map(), ratedCount: 0,
    });
    const s = sittings.get(token);
    return {
        token, ...where, kind: 'review', ...reviewCounts(s), language: uiLanguage(),
        text: `A card review of ${queue.length} card${queue.length === 1 ? '' : 's'} from ${scopeName(s)} is open for the learner in the view. `
            + 'You cannot see the cards: the learner reviews them there and Terramentor schedules each one. Wait for the learner to finish.',
    };
}

/** The card on screen (the same one again until it is rated), or the end of the session. */
export function reviewNext(token, { anyway = false } = {}) {
    const s = find(token, 'review');
    const now = Date.now();
    if (!s.current) {
        const idx = nextIndex(s, now, anyway === true);
        if (idx !== null) s.current = { idx, presentationId: newAttemptId(), revealed: false };
    }
    while (s.current) {
        const card = cardRow(s.queue[s.current.idx]);
        if (card) return { kind: 'review', ...reviewCounts(s), card: cardFront(card, s.current.presentationId), revealed: s.current.revealed };
        // Deleted since the session opened: it is not owed any more.
        s.reviewed.add(s.current.idx);
        s.gone.add(s.current.idx);
        s.pending.delete(s.current.idx);
        const idx = nextIndex(s, now, anyway === true);
        s.current = idx === null ? null : { idx, presentationId: newAttemptId(), revealed: false };
    }
    let soonest = null;
    for (const at of s.pending.values()) if (soonest === null || at < soonest) soonest = at;
    const wait = soonest === null ? null : gapBothWays(Math.max(1, Math.ceil((soonest - now) / 60_000)) / 1440);
    return {
        kind: 'review', ...reviewCounts(s), done: true,
        ...(wait ? { waiting: { count: s.pending.size, readyIn: `in ${wait.words}`, readyInGap: wait.gap } } : {}),
    };
}

function currentCard(s, presentationId) {
    if (!s.current || s.current.presentationId !== presentationId) {
        throw new SittingError(409, 'That card is no longer the one on screen.');
    }
    const card = cardRow(s.queue[s.current.idx]);
    if (!card) throw new SittingError(404, 'That card was deleted.');
    return card;
}

/** The answer side, and what each rating would schedule. */
export function reviewReveal(token, presentationId) {
    const s = find(token, 'review');
    const card = currentCard(s, presentationId);
    s.current.revealed = true;
    configureScheduler();
    const now = new Date();
    const retention = getRetention(card.project_id);
    const both = RATINGS.map(r => [r, gapBothWays(computeNextInterval(card, r, now, retention).intervalDays)]);
    const intervals = Object.fromEntries(both.map(([r, { words }]) => [r, words]));
    const gaps = Object.fromEntries(both.map(([r, { gap }]) => [r, gap]));
    return {
        kind: 'review', ...reviewCounts(s),
        card: { ...cardFront(card, presentationId), back: plain(card.back), ...(card.extra ? { extra: plain(card.extra) } : {}) },
        revealed: true, intervals, gaps,
    };
}

/**
 * Rate the card on screen. Written once per presentation: a retry of a rating
 * whose answer was lost gets the first outcome and writes nothing.
 */
export function reviewRate(token, presentationId, rating) {
    const s = find(token, 'review');
    if (!RATINGS.includes(rating)) throw new SittingError(400, 'A rating is again, hard, good or easy.');
    if (typeof presentationId === 'string' && s.rated.has(presentationId)) {
        return { ...s.rated.get(presentationId), duplicate: true, ...reviewCounts(s) };
    }
    const card = currentCard(s, presentationId);
    if (!s.current.revealed) throw new SittingError(409, 'Show the answer before rating the card.');
    configureScheduler();
    const now = new Date();
    const update = computeSrsUpdate(card, rating, now, getRetention(card.project_id));
    const { duplicate, outcome } = recordOnce('agent_review', presentationId, () => {
        const written = writeCard(card.id, update);
        if (written.status !== 200) throw new SittingError(written.status, written.json?.error || 'The rating was not saved.');
        return { rating, next_review: update.next_review };
    });
    const back = requeueAt(update);
    const idx = s.current.idx;
    if (!duplicate) {
        s.undo.push({ presentationId, idx, cardId: card.id, snapshot: srsSnapshot(card, update.last_reviewed), wasPendingAt: s.pending.get(idx) ?? null });
        s.ratedCount++;
    }
    if (back != null) s.pending.set(idx, back);
    else { s.pending.delete(idx); s.reviewed.add(idx); }
    s.current = null;
    const result = { kind: 'review', rated: outcome.rating };
    s.rated.set(presentationId, result);
    return { ...result, ...reviewCounts(s), ...(duplicate ? { duplicate: true } : {}) };
}

/**
 * Take back the session's last rating: the card's whole prior state is restored
 * (`srsSnapshot`) and it is on screen again. A card rated since elsewhere, or
 * deleted since, keeps that rating, and Undo moves on to the one before it.
 *
 * The request names the rating (`undoable`), so a retry gets the first answer
 * and never takes back a second rating.
 */
export function reviewUndo(token, presentationId) {
    const s = find(token, 'review');
    if (typeof presentationId !== 'string' || !presentationId) throw new SittingError(400, 'Name the rating to take back (the session\'s undoable).');
    const before = s.undone.get(presentationId);
    if (before) return { ...(before.undone ? reviewNext(token) : { kind: 'review', ...reviewCounts(s) }), ...before, duplicate: true };
    const last = s.undo[s.undo.length - 1];
    if (!last) throw new SittingError(409, 'There is no rating to take back.');
    if (last.presentationId !== presentationId) throw new SittingError(409, 'That is not the last rating any more.');
    s.undo.pop();
    const written = writeCard(last.cardId, last.snapshot);
    // Rated again or deleted since: that rating stays, for good, and must not
    // block the ratings before it. Any other refusal (a reported card) keeps the
    // undo for when the refusal is lifted.
    const reason = written.json?.conflict;
    if (written.status !== 200 && (reason === 'deleted' || reason === 'reviewed_since')) {
        const kept = { undone: false, reason, message: reason === 'deleted'
            ? 'This card has been deleted since, so that rating stays.'
            : 'This card was reviewed again since, so that rating stays.' };
        s.undone.set(presentationId, kept);
        if (reason === 'deleted') {
            // Out of the session, as when it is met on the way: not owed, not
            // counted as finished, and none of its ratings left to take back.
            s.reviewed.add(last.idx);
            s.gone.add(last.idx);
            s.pending.delete(last.idx);
            s.undo = s.undo.filter(u => u.idx !== last.idx);
        }
        return { kind: 'review', ...kept, ...reviewCounts(s) };
    }
    if (written.status !== 200) {
        s.undo.push(last);
        throw new SittingError(written.status, written.json?.error || 'The rating could not be taken back.');
    }
    s.reviewed.delete(last.idx);
    s.gone.delete(last.idx); // back from the trash
    if (last.wasPendingAt != null) s.pending.set(last.idx, last.wasPendingAt);
    else s.pending.delete(last.idx);
    s.ratedCount = Math.max(0, s.ratedCount - 1);
    s.current = { idx: last.idx, presentationId: newAttemptId(), revealed: false };
    s.undone.set(presentationId, { undone: true });
    return { undone: true, ...reviewNext(token) };
}
