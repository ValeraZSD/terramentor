// Two prompts around a lesson that are NOT evidence.
//
// Pre-questions: a topic's first part opens with ONE of the topic's own
// questions, a single tap, asked before anything is taught, and only when the
// app already holds a head start on the topic (`server/headStart.js`). An
// answer given before teaching says nothing about what was learned, so answers
// go to `pre_questions` and nowhere else: no `mastery_evidence`, `question_log`
// or `answer_attempts`. The feed row stays unread, so the question is asked
// again after the part that teaches it, where it counts.
// `tools/prequestion-gates.mjs` pins it.
//
// Explain-it-back: after a part, the learner may put it in their own words; the
// model marks that against the part's text and says why. Not evidence either:
// the part is a scroll away, the prompt has no vetted key, and only confident
// learners answer an optional box. The record is `explain_backs`.
//
// A weak or unclear account is questioned back: the marker asks ONE question,
// the learner answers (or says they do not know), and the whole exchange is
// marked again, up to FOLLOW_UPS_MAX questions. Each marking is its own row,
// never rewritten: `follow_ups` holds the questions and answers before it,
// `question` the one it asked.
import db from './database.js';
import { answerId, answerIs, answerIsKept, answerIsOn, answerIso } from './answerTime.js';
import { ANSWER_FORMATS, hasUsableKey } from './answerFormats.js';
import { drawFromNode } from './questionLog.js';
import { headStartFor } from './headStart.js';
import { AI_PROMPTS, aiProvenance, generateResponse } from './ai.js';
import { getNodeLanguage } from './language.js';
import { readReplyObject } from './jsonRepair.js';
import { feedRowIsProof } from './questionTrust.js';
import { recordOnce, recordedOnce } from './mastery.js';
import { apiError } from './clientError.js';
import { specFencesForReading } from './specFences.js';

export const PRE_QUESTIONS_MAX = 1;
// A tap, never typing: choice and true/false only.
const TAP_FORMATS = new Set(['multiple_choice', 'true_false']);
export const PRE_OUTCOMES = new Set(['answered', 'skipped']);
export const EXPLANATION_MAX = 2000;
// Questions back on one explanation, at most: past three the learner is
// being examined, not listened to.
export const FOLLOW_UPS_MAX = 3;
const QUESTION_MAX = 300;
// The part's text the marker reads, visuals left out: they are specs, not
// prose, and a long animation would push the explanation out of a small model.
// A code listing stays: on a programming course it IS what the part teaches.
const PART_TEXT_MAX = 6000;

/** One tap, graded here with no model: a pre-question must work with none set up. */
const gradedLocally = (q) => !!q && TAP_FORMATS.has(q.type) && ANSWER_FORMATS[q.type]?.grading === 'local' && hasUsableKey(q);

// Prepared once, on first use: preQuestionsFor runs inside composeFeed's topic loop.
const memo = (sql) => { let s = null; return () => (s ??= db.prepare(sql)); };
const askedStmt = memo('SELECT 1 FROM pre_questions WHERE node_id = ? LIMIT 1');
const feedRefStmt = memo("SELECT 1 FROM feed_items WHERE id = ? AND node_id = ? AND kind = 'question'");
const feedRowStmt = memo('SELECT 1 FROM feed_items WHERE id = ?');
const bankRefStmt = memo(`
    SELECT 1 FROM live_quizzes q JOIN json_each(q.questions) je
    WHERE q.node_id = ? AND json_extract(je.value, '$.uuid') = ? LIMIT 1
`);
const nodeStmt = memo('SELECT 1 FROM live_nodes nodes WHERE id = ?');
const insertPreStmt = memo(`
    INSERT INTO pre_questions (node_id, outcome, asked, answered, correct, items, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const lessonRowStmt = memo(`
    SELECT fi.id, fi.node_id, fi.content, fi.meta, n.title
    FROM feed_items fi JOIN live_nodes n ON n.id = fi.node_id
    WHERE fi.id = ? AND fi.kind = 'lesson'
`);
const explainedStmt = memo('SELECT 1 FROM explain_backs WHERE node_id = ? LIMIT 1');

/** Whether the learner explained a part of this topic back in their own words. */
export const hasExplainBack = (nodeId) => !!explainedStmt().get(nodeId);

const insertExplainStmt = memo(`
    INSERT INTO explain_backs (node_id, part_index, explanation, verdict, reason, generated_by, question, follow_ups, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const explainRowStmt = memo('SELECT node_id, part_index, explanation, question, follow_ups FROM explain_backs WHERE id = ?');
const explainUuidStmt = memo('SELECT uuid FROM explain_backs WHERE id = ?');
const markingStmt = memo('SELECT id, verdict, reason, question, follow_ups FROM explain_backs WHERE uuid = ?');
// The later markings of a part: a question answered already has its turn in
// one of them, and a second answer to it would re-roll past the cap.
const laterExplainStmt = memo('SELECT id, verdict, reason, question, explanation, follow_ups FROM explain_backs WHERE node_id = ? AND part_index = ? AND id > ? AND follow_ups IS NOT NULL ORDER BY id');

/**
 * The pre-questions for a topic whose first part is about to be served, or
 * none. `readyRows` are the topic's unread feed rows; `exclude` the bank
 * entries the page already holds (`quizId:index`).
 *
 * The topic's own per-part questions first, in part order: each was written
 * from its part and passed the feed's gates, and it is asked again after that
 * part. A topic asked from its bank has none, so its bank tops the list up.
 * No head start, or one the learner's own answers have already spent: none.
 */
export function preQuestionsFor(nodeId, readyRows, { exclude = new Set() } = {}) {
    const head = headStartFor(nodeId);
    if (!head || head.spent) return null;
    if (askedStmt().get(nodeId)) return null;
    const picks = [];
    for (const row of readyRows) {
        if (picks.length >= PRE_QUESTIONS_MAX) break;
        // The same trust rule as the bank draw below: no unverified key.
        if (row.kind !== 'question' || !feedRowIsProof(row)) continue;
        let q = null;
        try { q = JSON.parse(row.content); } catch { continue; }
        if (gradedLocally(q)) picks.push({ feedItemId: row.id, question: q });
    }
    if (picks.length < PRE_QUESTIONS_MAX) {
        const drawn = drawFromNode(nodeId, 9, { exclude }).questions;
        for (const d of drawn) {
            if (picks.length >= PRE_QUESTIONS_MAX) break;
            if (gradedLocally(d.question)) picks.push({ feedItemId: null, question: d.question });
        }
    }
    return picks.length ? picks : null;
}

const REF = /^(fi:[1-9]\d{0,11}|q:[0-9a-f-]{8,64})$/i;

/** Does a ref name one of this topic's questions: its feed row, or a bank entry by uuid? */
function refBelongs(nodeId, ref) {
    const [kind, id] = [ref.slice(0, ref.indexOf(':')).toLowerCase(), ref.slice(ref.indexOf(':') + 1)];
    // The question of an answer sent late may have been cleared away since: its
    // number is then no row's at all, so it is not another topic's question.
    if (kind === 'fi') return !!feedRefStmt().get(Number(id), nodeId) || (answerIsKept() && !feedRowStmt().get(Number(id)));
    return !!bankRefStmt().get(nodeId, id);
}

/**
 * The ref as it is stored. The row syncs, and a feed row's id is a cache id
 * that means nothing on another device, so a feed question is kept as `feed`;
 * a bank question keeps its uuid, which is the same everywhere.
 */
const storedRef = (ref) => (ref.toLowerCase().startsWith('fi:') ? 'feed' : ref);

/**
 * Record a topic's pre-question round, once. `items` are refs and whether
 * each answer matched its key (null: left blank); nothing else is kept, and
 * nothing here writes evidence. A topic has one round: a second one writes
 * nothing, and a kept one that comes second (server/answerTime.js) is refused.
 */
export function recordPreQuestions(nodeId, { outcome, items }) {
    if (!PRE_OUTCOMES.has(outcome)) return apiError('outcome must be answered or skipped');
    const list = Array.isArray(items) ? items.slice(0, PRE_QUESTIONS_MAX) : [];
    const clean = [];
    for (const it of list) {
        if (!it || typeof it.ref !== 'string' || !REF.test(it.ref)) return apiError('each item needs a ref');
        // A skipped round answered nothing, whatever the body says.
        const correct = outcome === 'answered' && typeof it.correct === 'boolean' ? it.correct : null;
        clean.push({ ref: it.ref, correct });
    }
    const subject = `node:${nodeId}`;
    if (recordedOnce('pre_questions', answerId(), subject)) return { duplicate: true };
    if (!nodeStmt().get(nodeId)) return { missing: true };
    // Only this topic's own questions are kept: a ref to anything else is dropped.
    const kept = clean.filter(it => refBelongs(nodeId, it.ref));
    const done = db.transaction(() => {
        if (askedStmt().get(nodeId)) return { duplicate: true };
        return recordOnce('pre_questions', answerId(), () => {
            insertPreStmt().run(
                nodeId, outcome, kept.length,
                kept.filter(i => i.correct !== null).length,
                kept.filter(i => i.correct === true).length,
                JSON.stringify(kept.map(i => ({ ref: storedRef(i.ref), correct: i.correct }))),
                answerIso(),
            );
            return { ok: true };
        }, subject).outcome;
    })();
    answerIs(done.ok ? 'recorded' : 'refused');
    return done;
}

/**
 * The part's text for the marker: visuals out, drills as their pairs, code
 * kept, capped (specFences.js). A long part
 * loses its MIDDLE, not its end: the conclusion is what an explanation most
 * often states.
 */
export function partProse(markdown) {
    const text = specFencesForReading(String(markdown || ''), { label: '[figure]', unclosed: true })
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (text.length <= PART_TEXT_MAX) return text;
    const tail = Math.floor(PART_TEXT_MAX / 3);
    return `${text.slice(0, PART_TEXT_MAX - tail)}\n\n[…]\n\n${text.slice(-tail)}`;
}

/**
 * The marker's reply, or null when it holds no usable verdict. `ask`: the
 * marker was allowed a question back; a "good" account never gets one, and
 * one the marker was not allowed is dropped, whatever the reply holds.
 */
export function parseExplainVerdict(text, { ask = false } = {}) {
    let r;
    try { r = readReplyObject(text, undefined, (o) => 'verdict' in o); } catch { return null; }
    const verdict = typeof r?.verdict === 'string' ? r.verdict.trim().toLowerCase() : '';
    if (!['good', 'weak', 'unsure'].includes(verdict)) return null;
    const reason = typeof r.reason === 'string' ? r.reason.trim().slice(0, 600) : '';
    const asked = ask && verdict !== 'good' && typeof r.question === 'string' ? r.question.replace(/\s+/g, ' ').trim() : '';
    return { verdict, reason, question: asked ? asked.slice(0, QUESTION_MAX) : null };
}

/** The questions and answers stored on a marking, or none. */
function followUpsOf(stored) {
    let list = [];
    try { list = JSON.parse(stored || '[]'); } catch { /* none */ }
    return Array.isArray(list) ? list.filter(t => t && typeof t.question === 'string') : [];
}

// A reply already on its way to the marker: a second press is not a second turn.
const replying = new Set();

/** A stored marking as the screen is answered. */
const markingOf = (row) => ({
    id: row.id, verdict: row.verdict, reason: row.reason ?? '',
    question: row.question ? { text: row.question, n: followUpsOf(row.follow_ups).length + 1, of: FOLLOW_UPS_MAX } : null,
});

// Three parts, the third (a topic) left out: the shape of a stream card's
// subject, which sync translates (server/syncWire.js).
const explainSubject = (feedItemId) => `explain|fi-${feedItemId}|`;

/**
 * The marking this very request already has, or null: a kept explanation sent
 * a second time is not marked again, whatever has become of the model or the
 * part since. `{ missing: true }` when it was deleted with its topic.
 */
export function markingAlreadyGiven(feedItemId) {
    const prior = recordedOnce('explain', answerId(), explainSubject(feedItemId));
    if (!prior) return null;
    const row = prior.outcome?.marking ? markingStmt().get(prior.outcome.marking) : null;
    return row ? markingOf(row) : { missing: true };
}

/**
 * Mark an explanation of one lesson part against that part's text, as the
 * server stores it (never text the client sends). Stores the record and
 * returns `{ id, verdict, reason, question }`; a reply with no verdict is
 * `unsure`, said so, and stored as such. Throws when the model cannot be
 * reached: nothing stored.
 *
 * `reply`: an answer to the question a stored marking asked, `{ replyTo, text }`
 * or `{ replyTo, dontKnow: true }`. The explanation and the earlier turns are
 * read from that row, never from the client; the whole exchange is marked
 * again. `question` is `{ text, n, of }` when the marker asks one back, else
 * null: never on a good account, never past FOLLOW_UPS_MAX, never after "I
 * don't know" (that gap gets what the part says instead).
 */
export async function markExplanation(feedItemId, explanation, reply = null) {
    const row = lessonRowStmt().get(feedItemId);
    if (!row || !answerIsOn(row.node_id)) return { missing: true };
    let meta = {};
    try { meta = JSON.parse(row.meta || '{}') || {}; } catch { /* no meta */ }
    const partIndex = Number.isInteger(meta.partIndex) ? meta.partIndex : 1;
    let account = explanation;
    let followUps = [];
    if (reply) {
        const prev = explainRowStmt().get(reply.replyTo);
        if (!prev || prev.node_id !== row.node_id || prev.part_index !== partIndex) return { noMarking: true };
        const earlier = followUpsOf(prev.follow_ups);
        if (!prev.question || earlier.length >= FOLLOW_UPS_MAX) return { closed: true };
        account = prev.explanation;
        followUps = [...earlier, reply.dontKnow
            ? { question: prev.question, answer: null, dont_know: true }
            : { question: prev.question, answer: reply.text }];
        // Already answered: the same answer again (a client that gave up
        // waiting) gets the stored marking back; any other answer is refused.
        const asked = (list) => JSON.stringify(list.map(t => t.question));
        const turns = (list) => JSON.stringify(list.map(t => [t.question, t.dont_know ? null : t.answer]));
        const answered = laterExplainStmt().all(row.node_id, partIndex, reply.replyTo)
            .filter(r => r.explanation === prev.explanation && asked(followUpsOf(r.follow_ups).slice(0, followUps.length)) === asked(followUps));
        const same = answered.find(r => turns(followUpsOf(r.follow_ups)) === turns(followUps));
        if (same) {
            answerIs('recorded');
            return markingOf(same);
        }
        if (answered.length) return { closed: true };
    }
    const ask = followUps.length < FOLLOW_UPS_MAX && !followUps.at(-1)?.dont_know;
    if (reply) {
        if (replying.has(reply.replyTo)) return { busy: true };
        replying.add(reply.replyTo);
    }
    try {
        // The reason and the question are read by the learner: in the language
        // of the topic's course.
        const { system, user } = AI_PROMPTS.explain_back(row.title, meta.partTitle || '', partProse(row.content), account,
            { lang: getNodeLanguage(row.node_id), followUps, ask });
        // Low temperature, as every verdict call: "Check again" on the same text
        // must not flip between good and weak.
        const answer = await generateResponse(user, system, [], { job: 'checks', temperature: 0.1, callId: 'feed.explain_back' });
        // No reason with no verdict: the screen says so in the learner's language.
        const parsed = parseExplainVerdict(answer, { ask }) ?? { verdict: 'unsure', reason: '', question: null };
        // Named by uuid: the stored outcome syncs, and a row number means
        // nothing on another device.
        const { outcome } = recordOnce('explain', answerId(), () => {
            const id = insertExplainStmt().run(row.node_id, partIndex, account, parsed.verdict, parsed.reason, aiProvenance({ job: 'checks' }),
                parsed.question, followUps.length ? JSON.stringify(followUps) : null, answerIso()).lastInsertRowid;
            return { marking: explainUuidStmt().get(id).uuid };
        }, explainSubject(feedItemId));
        return markingOf(markingStmt().get(outcome.marking));
    } finally {
        if (reply) replying.delete(reply.replyTo);
    }
}
