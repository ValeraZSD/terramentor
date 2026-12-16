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

/**
 * How far card ratings and drills alone can carry the number a learner SEES
 * (`shown_score`): the same ceiling a placement answer or a transferred topic
 * gets, below any pass line, and how far an agent's right claims may lift a
 * topic (claims.js). Four right cards are evidence and read as one; the gate
 * still counts only proving answers (`gate_score`).
 */
export const PRACTICE_CEILING = 0.6;

/** The shown number's ceiling under `threshold`: never at or over the line. */
export function practiceCeiling(threshold) {
    return Math.max(0, Math.min(PRACTICE_CEILING, threshold - 0.01));
}

/** Ranges a fitted rate may take: what server/bktOptimizer.js searches over. */
export const BKT_FIT_BOUNDS = { p_T: [0.02, 0.5], p_S: [0.02, 0.3] };

/** The learner's fitted rates from the `bkt_params` setting's text, or null when it holds none in range. */
export function fittedRates(raw) {
    let p = null;
    try { p = raw ? JSON.parse(raw) : null; } catch { return null; }
    const inRange = (v, [lo, hi]) => typeof v === 'number' && v >= lo && v <= hi;
    return p && inRange(p.p_T, BKT_FIT_BOUNDS.p_T) && inRange(p.p_S, BKT_FIT_BOUNDS.p_S) ? { p_T: p.p_T, p_S: p.p_S } : null;
}

/** The rates a step runs with: each one given, else the fitted one, else the default. */
export function ratesOf(fitted, { p_T, p_S } = {}) {
    return {
        p_T: typeof p_T === 'number' ? p_T : (fitted?.p_T ?? BKT_PARAMS.p_T),
        p_S: typeof p_S === 'number' ? p_S : (fitted?.p_S ?? BKT_PARAMS.p_S),
    };
}

/**
 * The guess floor an evidence row was written with: its own `guess` where the
 * odds were known, else its format's (`byFormat`, answerFormats.js
 * GUESS_BY_FORMAT, handed in).
 */
export const guessOf = (meta, byFormat) => (typeof meta?.guess === 'number' && meta.guess > 0 && meta.guess < 1
    ? meta.guess
    : byFormat[meta?.questionType] ?? undefined);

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

/**
 * A topic's estimate rebuilt from its evidence (mastery.js replayOwnEvidence,
 * and a sync master's rescore): `rows` in the order they were answered, each
 * `{ score, total, p_G }`, from `start` (the seed the topic holds, or 0).
 * `claims` are wrong agent claims that lowered the estimate, each `{ after,
 * p_G }`: stepped in after row index `after` (-1 before the first row,
 * Infinity after the last), as claims.js stepped them, floored at a seed the
 * estimate still stands on. `trace(i, before, after)` sees each row's step.
 */
export function replayEvidence(rows, start, rates, { claims = [], trace = null } = {}) {
    const waiting = [...claims].sort((a, b) => a.after - b.after);
    let p = start;
    let attempts = 0;
    const lowerUpTo = (i) => {
        // i === Infinity drains every claim left, the unmarked ones too
        // (their `after` is Infinity, and Infinity < Infinity is false).
        while (waiting.length && (i === Infinity || waiting[0].after < i)) {
            const { p_G } = waiting.shift();
            const floor = start > 0 && p >= start ? start : 0;
            p = Math.max(floor, Math.min(p, bktStep(p, false, { p_G, ...rates }).p_K_posterior));
        }
    };
    rows.forEach((r, i) => {
        lowerUpTo(i);
        const before = p;
        if (r.total >= MIN_ASSESSMENT_QUESTIONS) {
            const prior = attempts === 0 ? Math.max(p || 0, BKT_PARAMS.p_L0) : p;
            p = bktBatch(prior, r.score, r.total, { p_G: r.p_G, ...rates });
        } else {
            for (let k = 0; k < r.total; k++) p = bktStep(p, k < r.score, { p_G: r.p_G, ...rates }).p_K_posterior;
        }
        attempts += r.total;
        trace?.(i, before, p);
    });
    lowerUpTo(Infinity);
    return p;
}

/**
 * What an agent's claim does to a topic's estimate (claims.js has the rules):
 * `before` the estimate (null: no row), `cap` how far right claims may lift
 * it, `held` whether a wrong claim lowered the topic since the app's last
 * answer there, `lastLowered` where the last such lowering left it (null:
 * none), `seed` the topic's larger seed. Returns `{ after, effect }`.
 */
export function claimStep({ before, correct, p_G, cap, held, lastLowered, seed }, rates) {
    let after = before;
    let effect = before == null ? 'no_estimate' : 'unchanged';
    if (correct) {
        if (held) return { after, effect: 'held' };
        const stepped = Math.min(cap, bktStep(before, true, { p_G, ...rates }).p_K_posterior);
        if (stepped > before + 1e-9) {
            after = stepped;
            effect = 'raised';
        } else if (before >= cap - 1e-9) {
            effect = 'at_cap';
        }
    } else if (before != null) {
        if (lastLowered != null && before <= lastLowered + 1e-9) return { after, effect: 'already_lowered' };
        const stepped = bktStep(before, false, { p_G, ...rates }).p_K_posterior;
        // The seed is a floor only while it stands: once the learner's own
        // answers have put the estimate under it, it is already withdrawn.
        const floor = seed > 0 && before >= seed ? seed : 0;
        after = Math.max(floor, Math.min(before, stepped));
        if (after < before) effect = 'lowered';
        else if (floor > 0 && floor >= Math.min(before, stepped)) effect = 'at_seed';
    }
    return { after, effect };
}
