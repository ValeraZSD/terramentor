import db from './database.js';
import { GUESS_BY_FORMAT } from './answerFormats.js';
import { RECALL_TOPIC, SLIPPED_TOPIC, recallCutoffs, slipParams } from './fading.js';

export const BKT_PARAMS = {
    // The prior for a topic's FIRST ASSESSMENT only. Single feed answers update
    // from the stored score, so an unprobed topic still begins at 0.0 (a 0.3
    // start would read 65% after one lucky guess and trip the decay logic). An
    // assessment of MIN_GATE_QUESTIONS or more on a never-measured topic starts
    // from this nominal prior instead: from the 0.01 floor the batch likelihood
    // would under-read a clearly passed assessment.
    p_L0: 0.3,      // BKT prior for a first assessment (see updateMasteryFromAttempt)
    p_T: 0.1,       // Transition probability (learning rate per attempt)
    p_G: 0.2,       // Guess probability (correct answer without knowing)
    p_S: 0.1,       // Slip probability (incorrect answer despite knowing)
    p_K_MIN: 0.01,  // Floor for knowledge probability
    p_K_MAX: 0.99,  // Ceiling for knowledge probability
};

/** Ranges a fitted rate may take — what server/bktOptimizer.js searches over. */
export const BKT_FIT_BOUNDS = { p_T: [0.02, 0.5], p_S: [0.02, 0.3] };

// The learner's own rates, when the optimiser has produced an accepted pair
// (`bkt_params` setting). Read through a short cache because every BKT update
// would otherwise cost a settings query; `reloadLearnerBktParams` drops it the
// moment the setting changes.
let learnerRates = { at: 0, rates: null };
const LEARNER_RATES_TTL_MS = 30_000;
export function getLearnerBktParams() {
    if (Date.now() - learnerRates.at < LEARNER_RATES_TTL_MS) return learnerRates.rates;
    let rates = null;
    try {
        const raw = db.prepare('SELECT value FROM settings WHERE key = ?').get('bkt_params')?.value;
        const p = raw ? JSON.parse(raw) : null;
        const inRange = (v, [lo, hi]) => typeof v === 'number' && v >= lo && v <= hi;
        if (p && inRange(p.p_T, BKT_FIT_BOUNDS.p_T) && inRange(p.p_S, BKT_FIT_BOUNDS.p_S)) rates = { p_T: p.p_T, p_S: p.p_S };
    } catch { rates = null; }
    learnerRates = { at: Date.now(), rates };
    return rates;
}
export function reloadLearnerBktParams() { learnerRates = { at: 0, rates: null }; }
function activeRates({ p_T, p_S } = {}) {
    const fitted = getLearnerBktParams();
    return {
        p_T: typeof p_T === 'number' ? p_T : (fitted?.p_T ?? BKT_PARAMS.p_T),
        p_S: typeof p_S === 'number' ? p_S : (fitted?.p_S ?? BKT_PARAMS.p_S),
    };
}

/**
 * Guess floor per answer format, owned by the format registry
 * (`answerFormats.js`). A re-export, not a `const` copy: a copy reads the
 * binding at load, which throws when reached from inside answerFormats.js's own
 * import chain.
 */
export { GUESS_BY_FORMAT as GUESS_BY_QUESTION_TYPE };

/**
 * The guess floor an evidence row was written with: its own `guess` where the
 * odds were known, else its format's.
 */
export const guessOfEvidence = (meta) => (typeof meta?.guess === 'number' && meta.guess > 0 && meta.guess < 1
    ? meta.guess
    : GUESS_BY_FORMAT[meta?.questionType] ?? undefined);

/**
 * @param {number} p_K_prior - Prior probability of knowing
 * @param {boolean} correct - Whether the answer was correct
 * @param {object} [opts] - `p_G` overrides the guess probability for this item
 * @returns {{ p_K_posterior, p_L_updated }}
 */
export function bktUpdate(p_K_prior, correct, { p_G: p_G_override, p_T: p_T_override, p_S: p_S_override } = {}) {
    const { p_S, p_T } = activeRates({ p_T: p_T_override, p_S: p_S_override });
    const p_G = typeof p_G_override === 'number' && p_G_override > 0 && p_G_override < 1
        ? p_G_override
        : BKT_PARAMS.p_G;

    const p_obs_given_know = correct ? (1 - p_S) : p_S;
    const p_obs_given_not_know = correct ? p_G : (1 - p_G);

    const p_know_and_obs = p_K_prior * p_obs_given_know;
    const p_not_know_and_obs = (1 - p_K_prior) * p_obs_given_not_know;

    const p_obs = p_know_and_obs + p_not_know_and_obs;

    if (p_obs === 0) return { p_K_posterior: p_K_prior, p_L_updated: p_K_prior };

    const p_K_given_obs = p_know_and_obs / p_obs;

    const p_L_updated = p_K_given_obs + (1 - p_K_given_obs) * p_T;

    const p_K_posterior = Math.max(BKT_PARAMS.p_K_MIN, Math.min(BKT_PARAMS.p_K_MAX, p_L_updated));

    return { p_K_posterior, p_L_updated: p_K_posterior };
}

/**
 * Posterior after a BATCH of `total` questions with `score` correct, as ONE
 * observation under ONE latent state (binomial likelihood under "knows" and
 * "does not know"), then ONE learn transition. This makes an assessment
 * order-independent: the per-question path applies a transition after every
 * answer, so answer order changed the result.
 *
 * The prior is floored at p_K_MIN: a 0 prior makes the "knows" branch vanish.
 * Log-space so 20 questions cannot underflow.
 */
export function bktBatchUpdate(p_K_prior, score, total, { p_G: p_G_override, p_T: p_T_override, p_S: p_S_override } = {}) {
    const { p_K_MIN, p_K_MAX } = BKT_PARAMS;
    const { p_S, p_T } = activeRates({ p_T: p_T_override, p_S: p_S_override });
    const p_G = typeof p_G_override === 'number' && p_G_override > 0 && p_G_override < 1
        ? p_G_override
        : BKT_PARAMS.p_G;
    const prior = Math.max(p_K_MIN, Math.min(p_K_MAX, Number(p_K_prior) || 0));
    const wrong = total - score;
    const logKnow = score * Math.log(1 - p_S) + wrong * Math.log(p_S);
    const logNot = score * Math.log(p_G) + wrong * Math.log(1 - p_G);
    const m = Math.max(logKnow, logNot);
    const a = prior * Math.exp(logKnow - m);
    const b = (1 - prior) * Math.exp(logNot - m);
    const posterior = a / (a + b);
    const learned = posterior + (1 - posterior) * p_T;
    return Math.max(p_K_MIN, Math.min(p_K_MAX, learned));
}

// Statements are prepared once, on first use, never at import (the reason
// headStart.js gives): list routes ask the eligibility read once per row
// (server/readyToProve.js).
const statements = new Map();
const stmt = (sql) => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
};

export function getNodeMastery(nodeId) {
    let record = stmt('SELECT * FROM node_mastery WHERE node_id = ?').get(nodeId);
    if (!record) {
        stmt('INSERT INTO node_mastery (node_id, mastery_score) VALUES (?, 0.0)').run(nodeId);
        record = stmt('SELECT * FROM node_mastery WHERE node_id = ?').get(nodeId);
    }
    return record;
}

// The evidence kinds BKT accepts, validated here rather than by a CHECK
// constraint, which SQLite cannot ALTER. This is the single write path: feed.js,
// the quiz and mastery routes and paper.js all funnel through it.
//
// Only PROVING_EVIDENCE_TYPES (answers the app graded) count toward the completion
// gate. 'drill' and 'flashcard' are PRACTICE: they move the retention estimate and
// the decay timer, and the gate reads the estimate with them taken out (capped at
// the stored estimate).
// 'placement' is a probe answer taken before study (server/placement.js):
// recorded, but its contribution is the seed it wrote, so it never proves.
// 'mock' is a self-marked past paper (server/mockExams.js): practice, never
// proves.
export const VALID_EVIDENCE_TYPES = ['quiz', 'flashcard', 'mastery_check', 'drill', 'paper', 'placement', 'mock'];
export const PROVING_EVIDENCE_TYPES = ['quiz', 'mastery_check', 'paper'];
export const PROVING_EVIDENCE_SQL = `evidence_type IN (${PROVING_EVIDENCE_TYPES.map(t => `'${t}'`).join(', ')})`;
// Practice is everything else that runs BKT: defined by exclusion, so a new
// evidence type is practice (fails closed) until it is listed as proving.
// Placement rows never ran BKT; their seed is their contribution.
export const PRACTICE_EVIDENCE_SQL = `evidence_type NOT IN (${[...PROVING_EVIDENCE_TYPES, 'placement'].map(t => `'${t}'`).join(', ')})`;

/** Upper bound on questions in ONE attempt — no assessment here is remotely this long. */
export const MAX_ATTEMPT_QUESTIONS = 500;

/**
 * ONE SUBMISSION, ONE RECORD. The client names each presentation of an answer
 * with an attempt id and resends the same id on a retry or double press.
 * `recordOnce` runs the writes in one transaction and stores the id with its
 * outcome; the same id again gets that outcome (`duplicate: true`) and writes
 * nothing. Keyed on the id, never the question. With no id the writes still run
 * in one transaction. `surface` keeps the three submissions' ids apart.
 */
const ATTEMPT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const ATTEMPT_ID_ERROR = 'attemptId must be 1-64 characters of A-Z, a-z, 0-9, _ or -';

/** The id when valid, `null` when absent, `undefined` when present and malformed (the caller's 400). */
export function readAttemptId(value) {
    if (value === undefined || value === null) return null;
    return typeof value === 'string' && ATTEMPT_ID.test(value) ? value : undefined;
}

/**
 * The same id sent for ANOTHER item is not a retry: it would get the first
 * item's outcome and the second answer would be dropped. `status` 409 is the
 * reply; a client issues a new id per presentation.
 */
export class AttemptReusedError extends Error {
    constructor() {
        super('This attemptId was already used for another answer; send a new one');
        this.status = 409;
    }
}

const recordTx = db.transaction((surface, attemptId, write, subject) => {
    if (attemptId) {
        const prior = db.prepare('SELECT outcome, subject FROM answer_attempts WHERE surface = ? AND attempt_id = ?').get(surface, attemptId);
        if (prior) {
            // A row from before subjects were kept (NULL) answers as it always did.
            if (subject != null && prior.subject != null && prior.subject !== subject) throw new AttemptReusedError();
            return { duplicate: true, outcome: prior.outcome == null ? null : JSON.parse(prior.outcome) };
        }
    }
    const outcome = write();
    if (attemptId) {
        db.prepare('INSERT INTO answer_attempts (surface, attempt_id, outcome, subject) VALUES (?, ?, ?, ?)')
            .run(surface, attemptId, outcome === undefined ? null : JSON.stringify(outcome), subject ?? null);
    }
    return { duplicate: false, outcome };
});

/**
 * Run `write` once per (surface, attemptId); see above. `subject` names what
 * was answered (a topic, a quiz, a question); the same id for another subject
 * throws `AttemptReusedError`. With no subject a reused id is the caller's to
 * catch: an agent review's id is issued by the server and checked against the
 * card on screen (`currentCard`), and a claim compares the stored outcome
 * (claims.js). IMMEDIATE, so a second process queues rather than races.
 */
export function recordOnce(surface, attemptId, write, subject = null) {
    return recordTx.immediate(surface, attemptId, write, subject == null ? null : String(subject));
}

/**
 * @param {number} nodeId - The node ID
 * @param {number} score - Correct answers
 * @param {number} total - Total questions
 * @param {string} evidenceType - one of VALID_EVIDENCE_TYPES
 * @param {object} metadata - Optional additional data
 * @returns {{ mastery_score, improved }}
 */
export function updateMasteryFromAttempt(nodeId, score, total, evidenceType = 'quiz', metadata = null) {
    if (!VALID_EVIDENCE_TYPES.includes(evidenceType)) {
        throw new Error(`Invalid evidence type "${evidenceType}" (expected one of: ${VALID_EVIDENCE_TYPES.join(', ')})`);
    }
    // Every endpoint funnels through here, so this is where the numbers are
    // checked once. A NaN binds as NULL and corrupts the counters for good; a
    // score above total credits questions that were never asked; and the
    // per-question loop below runs `total` times, so an absurd total is a
    // hung single-threaded server.
    if (!Number.isInteger(score) || !Number.isInteger(total) || score < 0 || total < 1
        || score > total || total > MAX_ATTEMPT_QUESTIONS) {
        throw new Error(`Invalid attempt: score=${score} total=${total} (need integers, 0 <= score <= total <= ${MAX_ATTEMPT_QUESTIONS})`);
    }
    return applyAttempt(nodeId, score, total, evidenceType, metadata);
}

// The evidence row and the counters it moves are ONE write. Inside a caller's
// transaction this runs as a savepoint.
const applyAttempt = db.transaction((nodeId, score, total, evidenceType, metadata) => {
    const record = getNodeMastery(nodeId);

    const evidenceId = Number(db.prepare(`
        INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata)
        VALUES (?, ?, ?, ?, ?)
    `).run(nodeId, evidenceType, score, total, metadata ? JSON.stringify(metadata) : null).lastInsertRowid);

    // With a known item format, its guess floor replaces the global default: a
    // correct true/false is weaker evidence than a correct calculation.
    const p_G = guessOfEvidence(metadata);
    let currentP;
    if (total >= MIN_GATE_QUESTIONS) {
        // An ASSESSMENT: one sitting, one observation, one transition
        // (bktBatchUpdate). A never-measured topic starts from the nominal
        // prior; one with evidence starts from its score; a seeded prior counts
        // when above the nominal one and is lifted to it when below, so
        // borrowed evidence helps and never handicaps.
        const cold = (record.total_attempts || 0) === 0;
        const prior = cold
            ? Math.max(record.mastery_score || 0, BKT_PARAMS.p_L0)
            : record.mastery_score;
        currentP = bktBatchUpdate(prior, score, total, { p_G });
    } else {
        // Single feed answers, and anything shorter than an assessment, update
        // per question from the stored score.
        currentP = record.mastery_score;
        for (let i = 0; i < total; i++) {
            const correct = i < score;
            currentP = bktUpdate(currentP, correct, { p_G }).p_K_posterior;
        }
    }

    const newTotalAttempts = record.total_attempts + total;
    const newCorrectAttempts = record.correct_attempts + score;

    db.prepare(`
        UPDATE node_mastery
        SET mastery_score = ?, total_attempts = ?, correct_attempts = ?,
            last_updated = CURRENT_TIMESTAMP
        WHERE node_id = ?
    `).run(currentP, newTotalAttempts, newCorrectAttempts, nodeId);

    return {
        mastery_score: currentP,
        improved: currentP > record.mastery_score,
        previous_score: record.mastery_score,
        total_attempts: newTotalAttempts,
        correct_attempts: newCorrectAttempts,
        // The row just written, so a caller can hang its sitting's review on
        // it (server/sittingReview.js).
        evidence_id: evidenceId,
    };
});

/**
 * Minimum questions an assessment must have to count as "strong" raw-score evidence.
 * Guards against a 1-question quiz trivially clearing the gate.
 */
export const MIN_GATE_QUESTIONS = 4;

/**
 * How far card ratings and drills alone can carry the number a learner SEES
 * (`shown_score`): the same ceiling a placement answer or a transferred topic
 * gets, below any pass line. Four right cards are evidence and read as one;
 * the gate still counts only proving answers (`gate_score`).
 */
export const PRACTICE_CEILING = 0.6;

/** The shown number's ceiling under `threshold`: never at or over the line. */
export function practiceCeiling(threshold) {
    return Math.max(0, Math.min(PRACTICE_CEILING, threshold - 0.01));
}

/**
 * Does a node meet the mastery threshold for completion? Eligible when it has evidence
 * AND either:
 *   (a) its BKT posterior is at/above `threshold`, OR
 *   (b) it has one real assessment (quiz/mastery_check/paper) of >= MIN_GATE_QUESTIONS
 *   questions at >= `checkPass` raw accuracy.
 * Clause (b) exists because the posterior is order-dependent and can land below the
 * threshold after a clearly passing assessment.
 *
 * **Practice never proves.** Card ratings and drills move `mastery_score`, but clause (a)
 * reads `gate_score`: the PROVING_EVIDENCE_TYPES replayed from the seed (with any
 * lowering a wrong agent claim made, and no lift a right one made), never more than
 * `mastery_score`. Practice is also not the node's "own answers": only proving answers
 * un-borrow a seed.
 *
 * **Transferred priors suspend clause (a).** Part of a seeded posterior was never earned
 * here (server/masteryTransfer.js), so on such a node the BKT clause needs
 * MIN_GATE_QUESTIONS answers of the node's OWN. Clause (b) is untouched. Transfer saves
 * the teaching, never the proving.
 *
 * @param {number} nodeId
 * @param {number} threshold - Minimum BKT posterior (default 0.85)
 * @param {number} checkPass  - Minimum raw accuracy for assessment evidence (default 0.8)
 * @returns {{ eligible, mastery_score, gate_score, practice_lifted, evidence_count,
 *   threshold, has_evidence, passed_assessment, borrowed_estimate, own_answers,
 *   practice_right, practice_total, shown_score, practice_ceiling }}
 */
export function checkMasteryEligibility(nodeId, threshold = 0.85, checkPass = 0.8) {
    const record = getNodeMastery(nodeId);

    const evidenceCount = stmt(
        'SELECT COUNT(*) as count FROM mastery_evidence WHERE node_id = ?'
    ).get(nodeId);

    // Questions the app graded ON THIS NODE — what distinguishes a borrowed
    // estimate from a measured one. Practice is not counted (four ratings
    // would un-borrow a seed), nor a placement answer (it IS the seed).
    const counts = evidenceCounts(nodeId);
    const ownAnswers = counts.own;
    // A prior seeded by EITHER route is borrowed. The two are stored separately
    // so the UI can say which, but the gate must not care: both put part of the
    // posterior there without the learner proving it here.
    const borrowed = isBorrowed(record, ownAnswers);

    const strongEvidence = stmt(`
        SELECT 1 FROM mastery_evidence
        WHERE node_id = ?
          AND ${PROVING_EVIDENCE_SQL}
          AND total >= ?
          AND (score * 1.0 / total) >= ?
        LIMIT 1
    `).get(nodeId, MIN_GATE_QUESTIONS, checkPass);

    const hasEvidence = evidenceCount.count > 0;
    const passedAssessment = !!strongEvidence;
    // The estimate the gate reads: the stored one, with practice taken out by
    // replaying only proving evidence from the seed (the replay `rescoreNode`
    // runs, plus the lowering of each wrong agent claim, which a later card
    // would otherwise wash out). The MIN keeps whatever else lowered the stored
    // score (missed cards); practice rows never enter the replay.
    const gateScore = gateScoreOf(record, counts.practice > 0);
    const bktClause = gateScore >= threshold && !borrowed;
    const eligible = hasEvidence && (bktClause || passedAssessment);
    // The number a learner sees: what the gate counts, raised by practice or
    // an agent's right claims up to the ceiling, never above the stored
    // estimate. Right cards are not nothing, and they still cannot read as
    // over the line.
    const shownScore = (counts.practice > 0 || claimRaised(nodeId)) && !eligible
        ? Math.max(gateScore, Math.min(record.mastery_score, practiceCeiling(threshold)))
        : gateScore;

    return {
        eligible,
        mastery_score: record.mastery_score,
        gate_score: gateScore,
        // What a learner-facing reader prints (the end card, the refusal).
        shown_score: shownScore,
        practice_ceiling: practiceCeiling(threshold),
        // The estimate is over the line and only practice put it there. Only
        // with practice on the node, and only when the proving answers fall
        // short WITHOUT any claim too: an agent claim also opens the gap, and
        // "your cards raised this" would then be false.
        practice_lifted: counts.practice > 0 && !eligible && !borrowed && record.mastery_score >= threshold && gateScore < threshold
            && replayOwnEvidence(nodeId, seedOf(record), { provingOnly: true, claims: false }) < threshold,
        evidence_count: evidenceCount.count,
        threshold,
        has_evidence: hasEvidence,
        passed_assessment: passedAssessment,
        // Surfaced so a caller can explain a gate that would otherwise look
        // broken: part of the estimate was borrowed from another project.
        borrowed_estimate: borrowed,
        own_answers: ownAnswers,
        // Card ratings and drill answers on this node, right of total: what
        // a reader shows beside `gate_score` when practice is not counted.
        practice_right: counts.practice_right,
        practice_total: counts.practice_total,
    };
}

/**
 * Write a **seeded prior**, an estimate this node did not earn here (mastery
 * transfer or placement). They are stored in their own columns but written here
 * so `mastery_score` has one author: two direct writers would clobber each
 * other.
 *
 * Seeds combine with **MAX, never a sum**: two routes to one belief are not
 * twice the evidence.
 *
 * Refuses a node with real BKT measurement (`total_attempts > 0`): measurement
 * owns the estimate.
 *
 * @param {number} nodeId
 * @param {'transfer'|'placement'} kind
 * @param {number} prior   0 or less clears this kind's seed
 * @param {Array}  sources provenance, stored as JSON for the UI
 * @returns {{written: boolean, score: number}}
 */
const SEED_COLUMNS = {
    transfer: { prior: 'transferred_prior', sources: 'transfer_sources', at: 'transfer_at' },
    placement: { prior: 'placement_prior', sources: 'placement_sources', at: 'placement_at' },
};

export function applySeededPrior(nodeId, kind, prior, sources = []) {
    const col = SEED_COLUMNS[kind];
    if (!col) throw new Error(`Unknown seeded-prior kind "${kind}"`);

    const record = getNodeMastery(nodeId);
    if ((record.total_attempts || 0) > 0) {
        return { written: false, score: record.mastery_score, reason: 'measured' };
    }

    const value = prior > 0 ? prior : null;
    db.prepare(`
        UPDATE node_mastery
        SET ${col.prior} = ?, ${col.sources} = ?, ${col.at} = ${value == null ? 'NULL' : 'CURRENT_TIMESTAMP'}
        WHERE node_id = ?
    `).run(value, value == null ? null : JSON.stringify(sources), nodeId);

    // Recompute from BOTH columns rather than from the value just written, so
    // clearing one seed falls back to the other instead of to zero.
    const after = db.prepare(
        'SELECT transferred_prior, placement_prior FROM node_mastery WHERE node_id = ?'
    ).get(nodeId);
    // A right agent claim's lift still standing on this unmeasured topic
    // combines with a seed written after it by MAX, as two seeds do
    // (server/claims.js). Withdrawing a seed is unchanged: the score falls to
    // what the other seed gives.
    const score = Math.max(after.transferred_prior ?? 0, after.placement_prior ?? 0,
        value == null ? 0 : standingClaimLift(nodeId, record.mastery_score));

    db.prepare(
        'UPDATE node_mastery SET mastery_score = ?, last_updated = CURRENT_TIMESTAMP WHERE node_id = ?'
    ).run(score, nodeId);

    return { written: true, score };
}

/**
 * A node's evidence, counted the way the gate reads it: `own` = answers the app
 * graded on this node (proving rows only: practice would un-borrow a seed in four
 * ratings, and a placement answer IS the seed); `practice` = practice rows,
 * `practice_right` / `practice_total` = their answers.
 */
function evidenceCounts(nodeId) {
    return stmt(`
        SELECT COALESCE(SUM(CASE WHEN ${PROVING_EVIDENCE_SQL} THEN total END), 0) AS own,
               COUNT(CASE WHEN ${PRACTICE_EVIDENCE_SQL} THEN 1 END) AS practice,
               COALESCE(SUM(CASE WHEN ${PRACTICE_EVIDENCE_SQL} THEN score END), 0) AS practice_right,
               COALESCE(SUM(CASE WHEN ${PRACTICE_EVIDENCE_SQL} THEN total END), 0) AS practice_total
        FROM mastery_evidence WHERE node_id = ?
    `).get(nodeId);
}

/** Seeded by either route and not yet answered here enough to stand on its own. */
function isBorrowed(record, ownAnswers) {
    const seeded = record.transferred_prior != null || record.placement_prior != null;
    return seeded && ownAnswers < MIN_GATE_QUESTIONS;
}

/** Where a replay starts: the seed a node holds (they combine by MAX), else 0. */
const seedOf = (record) => Math.max(record.transferred_prior ?? 0, record.placement_prior ?? 0);

/**
 * The estimate a right agent claim lifted this node to, while it still
 * stands: the latest claim that moved the estimate raised it (a claim that
 * moved nothing, such as one at the cap, is passed over) and nothing has
 * moved it since. 0 otherwise.
 */
function standingClaimLift(nodeId, current) {
    const last = stmt(
        'SELECT mastery_before, mastery_after FROM mastery_claims WHERE node_id = ? AND mastery_after <> mastery_before ORDER BY id DESC LIMIT 1'
    ).get(nodeId);
    if (!last || !(Number(last.mastery_after) > Number(last.mastery_before))) return 0;
    return Math.abs(Number(current) - Number(last.mastery_after)) < 1e-9 ? Number(last.mastery_after) : 0;
}

/** An agent claim lowered (a wrong one) or lifted (a right one) this node's estimate. */
const claimMoved = (nodeId) => !!stmt(
    'SELECT 1 FROM mastery_claims WHERE node_id = ? AND mastery_after <> mastery_before LIMIT 1'
).get(nodeId);
/** A right agent claim lifted this node's estimate (server/claims.js). */
const claimRaised = (nodeId) => !!stmt(
    'SELECT 1 FROM mastery_claims WHERE node_id = ? AND correct = 1 AND mastery_after > mastery_before LIMIT 1'
).get(nodeId);

/**
 * The estimate the gate reads for a `node_mastery` row (see
 * checkMasteryEligibility): `mastery_score` with practice evidence and every
 * right agent claim's lift taken out and every lowering agent claim kept,
 * never above it. Replayed only when practice or a claim moved it (otherwise
 * the stored score IS that estimate); a rebuild of
 * the stored score drops claims (claims.js) but this replay keeps them, so the
 * gate's answer does not depend on whether the topic was ever rebuilt or ever
 * met a card. `practice` = whether the node has practice evidence, when the
 * caller already counted it.
 */
function gateScoreOf(record, practice) {
    const hasPractice = practice ?? !!stmt(
        `SELECT 1 FROM mastery_evidence WHERE node_id = ? AND ${PRACTICE_EVIDENCE_SQL} LIMIT 1`
    ).get(record.node_id);
    const replay = hasPractice || claimMoved(record.node_id);
    return replay
        ? Math.min(record.mastery_score, replayOwnEvidence(record.node_id, seedOf(record), { provingOnly: true }))
        : record.mastery_score;
}

/**
 * Is this topic proven by its estimate? Clause (a) of checkMasteryEligibility
 * alone (clause (b), a passed sitting, is not asked), for anything that calls a
 * topic proven that way: the finished-project screen's count, mastery
 * transfer's choice of a twin to borrow from, the Atlas bridge flag. Answers on
 * this node (`total_attempts > 0`), not a borrowed seed, and the gate's
 * estimate, so cards and drills alone are not. Reads only: a node with no row
 * is not proven.
 */
export function estimateProven(nodeId, threshold) {
    const record = stmt('SELECT * FROM node_mastery WHERE node_id = ?').get(nodeId);
    if (!record || !(record.total_attempts > 0) || record.mastery_score < threshold) return false;
    const counts = evidenceCounts(nodeId);
    if (isBorrowed(record, counts.own)) return false;
    return gateScoreOf(record, counts.practice > 0) >= threshold;
}

/**
 * The estimate a node's own evidence earns, replayed in order from `start` with the arithmetic of
 * `updateMasteryFromAttempt` (cold start judged on the replayed rows alone). Placement rows are
 * skipped: they never ran BKT.
 *
 * `provingOnly` is the estimate the gate reads: practice is skipped, and each wrong agent claim
 * that lowered the estimate (server/claims.js, at most one per evidence mark) is stepped in again
 * after the rows it followed, so a later card cannot wash it out. The plain replay drops claims, as
 * claims.js intends. A claim is stepped from the replayed estimate at its place, so its step may
 * differ from the stored one; the gate takes the lower. A claim with no mark is stepped last (fails
 * closed). `claims: false` replays the proving rows alone (what `practice_lifted` asks).
 */
function replayOwnEvidence(nodeId, start, { provingOnly = false, claims: withClaims = provingOnly, trace = null } = {}) {
    const rows = stmt(`
        SELECT id, score, total, metadata FROM mastery_evidence
        WHERE node_id = ? AND ${provingOnly ? PROVING_EVIDENCE_SQL : "evidence_type != 'placement'"}
        ORDER BY id
    `).all(nodeId);
    const claims = [];
    if (withClaims) {
        const seen = new Set();
        for (const c of stmt(`
            SELECT evidence_mark, question_type FROM mastery_claims
            WHERE node_id = ? AND correct = 0 AND mastery_after < mastery_before
            ORDER BY id
        `).all(nodeId)) {
            const mark = c.evidence_mark ?? Infinity;
            if (!seen.has(mark)) { seen.add(mark); claims.push({ mark, p_G: GUESS_BY_FORMAT[c.question_type] }); }
        }
        claims.sort((a, b) => a.mark - b.mark);
    }
    let p = start;
    let attempts = 0;
    // The claim's own step (claims.js): one wrong answer, floored at a seed
    // the estimate still stands on.
    const lowerUpTo = (id) => {
        while (claims.length && (id === Infinity || claims[0].mark < id)) {
            const { p_G } = claims.shift();
            const floor = start > 0 && p >= start ? start : 0;
            p = Math.max(floor, Math.min(p, bktUpdate(p, false, { p_G }).p_K_posterior));
        }
    };
    for (const r of rows) {
        lowerUpTo(r.id);
        let meta = null;
        try { meta = r.metadata ? JSON.parse(r.metadata) : null; } catch { /* no format recorded */ }
        const p_G = guessOfEvidence(meta);
        const before = p;
        if (r.total >= MIN_GATE_QUESTIONS) {
            const prior = attempts === 0 ? Math.max(p || 0, BKT_PARAMS.p_L0) : p;
            p = bktBatchUpdate(prior, r.score, r.total, { p_G });
        } else {
            for (let i = 0; i < r.total; i++) p = bktUpdate(p, i < r.score, { p_G }).p_K_posterior;
        }
        attempts += r.total;
        trace?.set(r.id, { before, after: p });
    }
    lowerUpTo(Infinity);
    return p;
}

/**
 * What each proving answer did to the estimate the gate reads: evidence id → `{
 * before, after }`, by the proving-only replay `gateScoreOf` runs, from the
 * seed the row holds now. The steps end at `shown_score` unless practice moved
 * it: cards lifted it, or missed practice or a trailing wrong agent claim
 * lowered it (`gate_score` under the last step). Practice and placement rows
 * are not in the trail. Reads only; the rates are today's.
 */
export function evidenceMoves(nodeId) {
    const record = stmt('SELECT transferred_prior, placement_prior FROM node_mastery WHERE node_id = ?').get(nodeId);
    const trace = new Map();
    if (record) replayOwnEvidence(nodeId, seedOf(record), { provingOnly: true, trace });
    return trace;
}

/**
 * Re-derive a topic's estimate after evidence rows were taken out or put back
 * (a reported item, server/itemReports.js): the replay `forgetSeed` runs, from
 * whatever seed the topic holds, and the counters moved by what changed
 * (`score`/`total` are the change, negative for evidence taken out).
 */
export function rescoreNode(nodeId, { score = 0, total = 0 } = {}) {
    const record = getNodeMastery(nodeId);
    const p = replayOwnEvidence(nodeId, seedOf(record));
    stmt(`
        UPDATE node_mastery
        SET mastery_score = ?, total_attempts = MAX(0, total_attempts + ?), correct_attempts = MAX(0, correct_attempts + ?)
        WHERE node_id = ?
    `).run(p, total, score, nodeId);
    return p;
}

/**
 * Forget a seed that was withdrawn, on a topic the learner has since answered.
 * `applySeededPrior` leaves such a row alone, but the seed's columns say "this
 * topic had a head start" (shorter plan, lighter schedule, estimate route to
 * the gate suspended), and a withdrawn head start must stop saying it.
 *
 * The score goes with it: every answer since was applied ON TOP of the seed,
 * and the gate only holds a borrowed estimate back while a seed column is set.
 * Clearing the column and keeping the score would let a discarded placement
 * pass the gate on one answer. So the answers are replayed from whatever seed
 * is left.
 */
export function forgetSeed(nodeId, kind) {
    const col = SEED_COLUMNS[kind];
    if (!col) throw new Error(`Unknown seeded-prior kind "${kind}"`);
    const cleared = db.prepare(
        `UPDATE node_mastery SET ${col.prior} = NULL, ${col.sources} = NULL, ${col.at} = NULL WHERE node_id = ? AND ${col.prior} IS NOT NULL`
    ).run(nodeId).changes > 0;
    if (!cleared) return false;
    const left = db.prepare('SELECT transferred_prior, placement_prior FROM node_mastery WHERE node_id = ?').get(nodeId);
    const start = seedOf(left);
    db.prepare('UPDATE node_mastery SET mastery_score = ? WHERE node_id = ?').run(replayOwnEvidence(nodeId, start), nodeId);
    return true;
}

/**
 * @param {number} projectId
 * @returns Array of { node_id, mastery_score, total_attempts, correct_attempts, evidence_count }
 */
export function getProjectMasteryStats(projectId) {
    return db.prepare(`
        SELECT
            nm.node_id,
            nm.mastery_score,
            nm.total_attempts,
            nm.correct_attempts,
            nm.last_updated,
            (SELECT COUNT(*) FROM mastery_evidence me WHERE me.node_id = nm.node_id) as evidence_count,
            (SELECT COUNT(*) FROM mastery_evidence me WHERE me.node_id = nm.node_id AND me.evidence_type = 'quiz') as quiz_count,
            (SELECT COUNT(*) FROM mastery_evidence me WHERE me.node_id = nm.node_id AND me.evidence_type = 'mastery_check') as mastery_check_count
        FROM node_mastery nm
        JOIN live_nodes n ON n.id = nm.node_id
        WHERE n.project_id = ?
        ORDER BY nm.mastery_score DESC
    `).all(projectId);
}

/**
 * Estimate how much a proven topic's mastery has *faded* since last review. The
 * stored `mastery_score` is frozen at the last review, so time is the decay
 * signal: a grace window of `decayDays`, then exponential forgetting with
 * half-life `decayDays`. Both derive from the `decay_days` setting.
 *
 * @param {number} masteryScore - stored BKT posterior at last review (0..1)
 * @param {string} lastUpdated  - SQLite 'YYYY-MM-DD HH:MM:SS' UTC timestamp
 * @param {number} decayDays    - grace window AND forgetting half-life, in days
 * @returns {number} faded mastery estimate (0..masteryScore)
 */
export function decayedMastery(masteryScore, lastUpdated, decayDays = 14) {
    if (!lastUpdated || decayDays <= 0) return masteryScore;
    // 'YYYY-MM-DD HH:MM:SS' (UTC) → parseable ISO instant.
    const last = new Date(lastUpdated.replace(' ', 'T') + 'Z').getTime();
    if (Number.isNaN(last)) return masteryScore;
    const days = (Date.now() - last) / 86_400_000;
    const effDays = Math.max(0, days - decayDays);
    if (effDays === 0) return masteryScore;
    return masteryScore * Math.exp((-Math.LN2 * effDays) / decayDays);
}

/**
 * Topics whose mastery has faded and are worth refreshing: not touched within
 * `decayDays`, or found slipped by a mock or look back (`RECALL_TOPIC` in
 * fading.js, which Today's list reads too). Used by the ghost-question /
 * daily-plan paths, which want a broad net. Completed nodes are included (the
 * Remember loop is about them fading); notes and skipped topics are not.
 *
 * @param {number} projectId
 * @param {number} decayDays - Days without review to start decaying
 * @param {Date} [now] - The instant the window ends at (gates pin it)
 * @param {{limit?: number|null}} [opts] - How many, oldest first (null = all):
 *   the recall pick reads past topics with nothing it may ask
 * @returns Array of nodes with decaying mastery
 */
export function getDecayingNodes(projectId, decayDays = 14, now = new Date(), { limit = 10 } = {}) {
    // A topic that slipped on a look back comes first: it was answered wrong
    // lately, a fading one only has not been asked in a while.
    return db.prepare(`
        SELECT
            nm.node_id,
            nm.mastery_score,
            nm.last_updated,
            n.title,
            n.status,
            ${SLIPPED_TOPIC} AS slipped
        FROM node_mastery nm
        JOIN live_nodes n ON n.id = nm.node_id
        WHERE n.project_id = ?
          AND ${RECALL_TOPIC}
        ORDER BY slipped DESC, nm.last_updated ASC
        LIMIT ?
    `).all(...slipParams(now), projectId, ...recallCutoffs(decayDays, now), limit ?? -1)
        .map(r => ({ ...r, slipped: r.slipped === 1 }));
}

export function getNodeMasteryDetail(nodeId, { threshold = 0.85, checkPass = 0.8 } = {}) {
    const record = getNodeMastery(nodeId);
    const evidence = db.prepare(`
        SELECT * FROM mastery_evidence
        WHERE node_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 20
    `).all(nodeId);

    // Against the CONFIGURED gate, not the defaults, or the detail disagrees
    // with the gate.
    const eligibility = checkMasteryEligibility(nodeId, threshold, checkPass);

    return {
        ...record,
        evidence,
        eligibility,
    };
}