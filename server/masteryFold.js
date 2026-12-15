// server/masteryFold.js — the arithmetic of a topic's estimate, with no
// database: one answer (`bktStep`), one assessment (`bktBatch`), and one
// observation folded into a topic's row (`foldObservation`). mastery.js runs
// it on the app's library with the learner's fitted rates; a sync master
// (server/syncMaster.js) can run the same fold on the library it serves,
// which it is handed rather than imports.
//
// Every rate is given by the caller: nothing here reads a setting.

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

/** Minimum questions an assessment must have to count as one sitting (mastery.js MIN_GATE_QUESTIONS). */
export const MIN_ASSESSMENT_QUESTIONS = 4;

const guessOr = (p_G) => (typeof p_G === 'number' && p_G > 0 && p_G < 1 ? p_G : BKT_PARAMS.p_G);

/** One answer: the posterior, then one learn transition. `p_T` and `p_S` are required. */
export function bktStep(p_K_prior, correct, { p_G, p_T, p_S }) {
    const guess = guessOr(p_G);
    const p_obs_given_know = correct ? (1 - p_S) : p_S;
    const p_obs_given_not_know = correct ? guess : (1 - guess);
    const p_know_and_obs = p_K_prior * p_obs_given_know;
    const p_not_know_and_obs = (1 - p_K_prior) * p_obs_given_not_know;
    const p_obs = p_know_and_obs + p_not_know_and_obs;
    if (p_obs === 0) return { p_K_posterior: p_K_prior, p_L_updated: p_K_prior };
    const p_K_given_obs = p_know_and_obs / p_obs;
    const p_L_updated = p_K_given_obs + (1 - p_K_given_obs) * p_T;
    const p_K_posterior = Math.max(BKT_PARAMS.p_K_MIN, Math.min(BKT_PARAMS.p_K_MAX, p_L_updated));
    return { p_K_posterior, p_L_updated: p_K_posterior };
}

/** One assessment: a binomial observation under one latent state, then ONE transition (log space). */
export function bktBatch(p_K_prior, score, total, { p_G, p_T, p_S }) {
    const { p_K_MIN, p_K_MAX } = BKT_PARAMS;
    const guess = guessOr(p_G);
    const prior = Math.max(p_K_MIN, Math.min(p_K_MAX, Number(p_K_prior) || 0));
    const wrong = total - score;
    const logKnow = score * Math.log(1 - p_S) + wrong * Math.log(p_S);
    const logNot = score * Math.log(guess) + wrong * Math.log(1 - guess);
    const m = Math.max(logKnow, logNot);
    const a = prior * Math.exp(logKnow - m);
    const b = (1 - prior) * Math.exp(logNot - m);
    const posterior = a / (a + b);
    const learned = posterior + (1 - posterior) * p_T;
    return Math.max(p_K_MIN, Math.min(p_K_MAX, learned));
}

/**
 * One observation (`score` of `total`) folded into a topic's row
 * (`mastery_score`, `total_attempts`, `correct_attempts`). Writes nothing.
 * An assessment is one observation from the stored score (a never-measured
 * topic from the nominal prior, or its seed when higher); anything shorter
 * steps once per answer from the stored score.
 */
export function foldObservation(record, score, total, rates) {
    let p;
    if (total >= MIN_ASSESSMENT_QUESTIONS) {
        const cold = (record.total_attempts || 0) === 0;
        const prior = cold ? Math.max(record.mastery_score || 0, BKT_PARAMS.p_L0) : record.mastery_score;
        p = bktBatch(prior, score, total, rates);
    } else {
        p = record.mastery_score;
        for (let i = 0; i < total; i++) p = bktStep(p, i < score, rates).p_K_posterior;
    }
    return {
        mastery_score: p,
        total_attempts: (record.total_attempts || 0) + total,
        correct_attempts: (record.correct_attempts || 0) + score,
    };
}
