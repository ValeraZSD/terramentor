// Placement probe: a short assessment taken before studying, spread across the curriculum.
// Its answers seed the BKT prior on the topics asked and on the ones they vouch for.
//
// Boundary, shared with server/masteryTransfer.js:
//   - A seeded prior is capped below any sane `mastery_threshold` (`PLACEMENT_CEILING`).
//   - `checkMasteryEligibility` suspends the BKT clause on a seeded node until it has
//     `MIN_GATE_QUESTIONS` answered questions of its OWN (not the probe answer, card
//     ratings or drills).
//   - Seeds combine with MAX, never a sum (`applySeededPrior`).
//   - A node with real measurement is never re-seeded.
// A probe saves the teaching, never the proving. What the saving is lives in
// server/headStart.js.
//
// Propagation is by curriculum ORDER, within one top-level section. Knowledge is modelled
// as a prefix of the leaf sequence (positions 0..E):
//   - correct at position k: everything at or before k is likely known
//   - wrong at position k: everything at or after k is likely not
// An unprobed topic is seeded when the nearest probe at or after it was correct, and
// blocked when the nearest probe at or before it was wrong. A conflict blocks rather than
// averages: over-seeding costs more than under-seeding.
// The prefix model needs a difficulty gradient, and a top-level section is the largest unit
// that can be assumed to have one. So probes are searched only in the topic's OWN section;
// a section with no probe is taught from zero. Not semantic similarity: it finds successors
// as readily as prerequisites. Model-free and deterministic, asserted by
// tools/placement-gates.mjs.
//
// Not here: in-flight adaptivity (each question costs a generation plus a cold-solve
// verification, so the learner would wait between questions), and true/false (a format at
// or above `MAX_GUESSABLE` seeds nothing, as an explicit rule).
// With no AI there is no probe.

import db from './database.js';
import { applySeededPrior, forgetSeed, GUESS_BY_QUESTION_TYPE } from './mastery.js';
import { HELP, logAnswers, readTiming, verdictOf } from './answerLog.js';
import { measureAnswer } from './answerMeasures.js';
import { layTopicDates } from './scheduling.js';
import { AI_PROMPTS, aiProvenanceFields, questionSource, generateResponse, checkAnswerWithAI, graderUnreached } from './ai.js';
import { nodeContext } from './promptContext.js';
import { parseQuestionReply, normalizeChoice, optionMeant, sanitizeExplanation } from './agentic.js';
import { questionDefects, verifyQuestion } from './feedQuality.js';
import { getProjectLanguage, getNodeLanguage } from './language.js';
import { isUnverified, settleFormFlag } from './questionTrust.js';
import { formTested, picksKey, readFormFlag } from './answerFormats.js';
import { KeyedError } from './clientError.js';

// An unfinished probe seeds only what it measured.
export const MAX_PROBE_QUESTIONS = 12;
// Below this a project is faster to study than to probe.
export const MIN_PROBE_CANDIDATES = 6;

// A correct answer ON the topic, before the format discount. Below the ceiling, so
// even the strongest single answer (short answer, guess floor 0.05) cannot reach it.
export const DIRECT_PRIOR = 0.55;
// Multiplier for a topic an answer only vouches for: an inference is weaker than a
// direct answer.
export const PROPAGATION_DISCOUNT = 0.7;
// Hard clamp, as TRANSFER_CEILING: strictly below any plausible mastery threshold.
export const PLACEMENT_CEILING = 0.6;
// Below this a head start ("you seem to know this already") is not supported.
export const PLACEMENT_MIN_PRIOR = 0.2;
// A format guessable at or above this rate is not evidence, however the discount
// lands. True/false (0.5) is the case; an unknown format counts as the most
// guessable known one, so it falls here too.
export const MAX_GUESSABLE = 0.35;


/**
 * The prior one probe answer is worth: `base × (1 − guess floor)`, as
 * `GUESS_BY_QUESTION_TYPE` discounts the BKT update. A format at or above
 * `MAX_GUESSABLE` is refused outright rather than discounted.
 */
export function priorFromAnswer(questionType, correct, { base = DIRECT_PRIOR } = {}) {
    if (!correct) return 0;
    const guess = GUESS_BY_QUESTION_TYPE[questionType];
    // Unknown format = the most guessable known one, so it never buys more.
    const floor = typeof guess === 'number' ? guess : Math.max(...Object.values(GUESS_BY_QUESTION_TYPE));
    if (floor >= MAX_GUESSABLE) return 0;
    return Math.min(PLACEMENT_CEILING, base * (1 - floor));
}

/**
 * A project's leaves in curriculum order (depth-first by `position`), each with its
 * top-level phase.
 *
 * In JS rather than a recursive CTE so "leaf" matches `LEAF_NODE` (server/today.js)
 * exactly: a non-note node with no non-note children.
 */
export function leafSequence(projectId) {
    const rows = db.prepare(`
        SELECT id, parent_id, title, position, status, is_note
        FROM live_nodes nodes
        WHERE project_id = ? AND is_note = 0
        ORDER BY position ASC, id ASC
    `).all(projectId);

    const byParent = new Map();
    for (const r of rows) {
        const key = r.parent_id ?? 0;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(r);
    }

    const out = [];
    const walk = (node, phase) => {
        const children = byParent.get(node.id) || [];
        if (children.length === 0) {
            out.push({
                node_id: node.id,
                title: node.title,
                status: node.status,
                seq: out.length,
                phase_id: phase ? phase.id : node.id,
                phase_title: phase ? phase.title : node.title,
            });
            return;
        }
        for (const c of children) walk(c, phase || node);
    };
    for (const root of byParent.get(0) || []) walk(root, null);
    return out;
}

/**
 * Leaves a probe may ask about: still open, with no mastery evidence of any kind
 * (inference must never overwrite measurement).
 */
export function probeCandidates(projectId) {
    const measured = new Set(db.prepare(`
        SELECT DISTINCT me.node_id
        FROM mastery_evidence me
        JOIN live_nodes n ON n.id = me.node_id
        WHERE n.project_id = ?
    `).all(projectId).map(r => r.node_id));

    return leafSequence(projectId).filter(l =>
        l.status !== 'completed' && l.status !== 'skipped' && !measured.has(l.node_id)
    );
}

/**
 * Apportion `limit` question slots across the phases (one each while the budget
 * allows, then largest remainder by candidate count; with more phases than slots,
 * sample phases evenly), then pick evenly spread leaves in each. Deterministic.
 */
export function selectProbeTargets(projectId, { limit = MAX_PROBE_QUESTIONS } = {}) {
    const candidates = probeCandidates(projectId);
    if (candidates.length === 0) return [];

    // Preserve first-appearance order of phases — that is curriculum order.
    const phases = [];
    const byPhase = new Map();
    for (const c of candidates) {
        if (!byPhase.has(c.phase_id)) { byPhase.set(c.phase_id, []); phases.push(c.phase_id); }
        byPhase.get(c.phase_id).push(c);
    }

    const budget = Math.max(1, Math.min(limit, candidates.length));
    const slots = new Map();

    if (phases.length >= budget) {
        for (let i = 0; i < budget; i++) {
            slots.set(phases[Math.floor(((i + 0.5) * phases.length) / budget)], 1);
        }
    } else {
        for (const p of phases) slots.set(p, 1);
        let remaining = budget - phases.length;
        if (remaining > 0) {
            const total = candidates.length;
            const shares = phases.map(p => {
                const exact = (byPhase.get(p).length / total) * remaining;
                return { phase: p, whole: Math.floor(exact), frac: exact - Math.floor(exact) };
            });
            for (const s of shares) { slots.set(s.phase, slots.get(s.phase) + s.whole); remaining -= s.whole; }
            // Ties go by phase order (stable sort).
            shares.sort((a, b) => b.frac - a.frac);
            for (let i = 0; i < remaining; i++) {
                const s = shares[i % shares.length];
                slots.set(s.phase, slots.get(s.phase) + 1);
            }
        }
    }

    const picked = [];
    for (const [phase, k] of slots) {
        const pool = byPhase.get(phase);
        const take = Math.min(k, pool.length);
        for (let i = 0; i < take; i++) {
            picked.push(pool[Math.floor(((i + 0.5) * pool.length) / take)]);
        }
    }

    // Spreading can land twice on one leaf in a short pool; dedupe, curriculum order.
    const seen = new Set();
    return picked
        .filter(p => (seen.has(p.node_id) ? false : (seen.add(p.node_id), true)))
        .sort((a, b) => a.seq - b.seq);
}

/**
 * Turn probe answers into seeded priors — the pure core, and the part
 * `tools/placement-gates.mjs` asserts.
 *
 * @param {Array}  sequence  every leaf, in curriculum order (from `leafSequence`)
 * @param {Array}  results   `[{ node_id, seq, correct, questionType }]` — one per answered probe question
 * @param {Set}    [measured] node ids that already have real evidence and must not be seeded
 * @returns {Map<number, {prior, kind, via, viaTitle}>}
 */
export function computeSeeds(sequence, results, measured = new Set()) {
    const seeds = new Map();
    if (!Array.isArray(results) || results.length === 0) return seeds;

    const probed = results
        .filter(r => r && Number.isFinite(r.seq))
        .map(r => ({
            ...r,
            prior: priorFromAnswer(r.questionType, !!r.correct),
        }))
        .sort((a, b) => a.seq - b.seq);
    if (probed.length === 0) return seeds;

    const probedSeqs = new Set(probed.map(p => p.seq));
    const byNode = new Map(sequence.map(l => [l.node_id, l]));

    // Topics asked directly. A wrong answer seeds nothing: no head start, not a penalty.
    for (const p of probed) {
        if (measured.has(p.node_id)) continue;
        if (p.prior >= PLACEMENT_MIN_PRIOR) {
            seeds.set(p.node_id, {
                prior: Math.min(PLACEMENT_CEILING, p.prior),
                kind: 'direct',
                via: p.node_id,
                viaTitle: byNode.get(p.node_id)?.title ?? null,
            });
        }
    }

    // Topics an answer vouches for: nearest probe on each side within the SAME
    // top-level section (see header). A probe whose leaf was deleted has no
    // section and vouches for nothing.
    for (const leaf of sequence) {
        if (probedSeqs.has(leaf.seq)) continue;
        if (measured.has(leaf.node_id)) continue;
        if (leaf.status === 'completed' || leaf.status === 'skipped') continue;

        const section = leaf.phase_id;
        const inSection = probed.filter(p => byNode.get(p.node_id)?.phase_id === section);
        if (inSection.length === 0) continue;

        let next = null;
        for (const p of inSection) { if (p.seq > leaf.seq) { next = p; break; } }
        if (!next || !next.correct) continue;

        let prev = null;
        for (const p of inSection) { if (p.seq < leaf.seq) prev = p; else break; }
        if (prev && !prev.correct) continue;             // conflict — stay conservative

        const prior = Math.min(PLACEMENT_CEILING, next.prior * PROPAGATION_DISCOUNT);
        if (prior < PLACEMENT_MIN_PRIOR) continue;
        seeds.set(leaf.node_id, {
            prior,
            kind: 'implied',
            via: next.node_id,
            viaTitle: byNode.get(next.node_id)?.title ?? null,
        });
    }

    return seeds;
}

// Only a probe of a live course: a deleted course's probe is not read, answered
// or graded, and writes no evidence, until its Restore.
const LIVE_COURSE = 'project_id IN (SELECT id FROM live_projects)';
const probeRow = db.prepare(`SELECT * FROM placement_probes WHERE id = ? AND ${LIVE_COURSE}`);

function parseJson(text, fallback) {
    try {
        const v = JSON.parse(text || '');
        return v ?? fallback;
    } catch (_) { return fallback; }
}

export function hydrateProbe(row) {
    if (!row) return null;
    return {
        id: row.id,
        projectId: row.project_id,
        state: row.state,
        targets: parseJson(row.targets, []),
        questions: parseJson(row.questions, []),
        answers: parseJson(row.answers, []),
        error: row.error,
        createdAt: row.created_at,
        completedAt: row.completed_at,
    };
}

/** The project's current probe, whatever state it is in, or null. */
export function getProbe(projectId) {
    return hydrateProbe(db.prepare(
        `SELECT * FROM placement_probes WHERE project_id = ? AND ${LIVE_COURSE} ORDER BY id DESC LIMIT 1`
    ).get(projectId));
}

/**
 * Whether a probe is worth offering, and if not, why. 'Too small' and 'already
 * done' are answers, not errors.
 */
export function probeAvailability(projectId) {
    const existing = getProbe(projectId);
    if (existing && existing.state !== 'failed') {
        return { available: false, reason: existing.state === 'done' ? 'done' : 'in-progress', probe: existing };
    }
    const candidates = probeCandidates(projectId);
    if (candidates.length < MIN_PROBE_CANDIDATES) {
        return { available: false, reason: 'too-small', candidates: candidates.length };
    }
    return {
        available: true,
        candidates: candidates.length,
        questions: Math.min(MAX_PROBE_QUESTIONS, candidates.length),
    };
}

// 'Not now' on the dashboard's offer. The dismissed project ids are ONE settings
// row holding a list, so a deleted project leaves an id behind, not a row.
const DISMISSED_KEY = 'placement_dismissed';

function dismissedIds() {
    const raw = db.prepare('SELECT value FROM settings WHERE key = ?').get(DISMISSED_KEY)?.value;
    try {
        const list = JSON.parse(raw || '[]');
        return Array.isArray(list) ? list.filter(Number.isInteger) : [];
    } catch {
        return [];
    }
}

export function isPlacementDismissed(projectId) {
    return dismissedIds().includes(projectId);
}

export function setPlacementDismissed(projectId, dismissed) {
    const ids = new Set(dismissedIds());
    if (dismissed) ids.add(projectId); else ids.delete(projectId);
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(DISMISSED_KEY, JSON.stringify([...ids]));
}

/**
 * Open the probe row before generation, so a reload mid-generation finds it rather
 * than starting a second one. Re-taking withdraws the previous probe's seeds first.
 */
export function createProbe(projectId, { limit = MAX_PROBE_QUESTIONS } = {}) {
    withdrawPlacement(projectId);
    db.prepare('DELETE FROM placement_probes WHERE project_id = ?').run(projectId);
    const targets = selectProbeTargets(projectId, { limit });
    if (targets.length === 0) throw new KeyedError('This course has no unmeasured topics left to place.');
    db.prepare(
        "INSERT INTO placement_probes (project_id, state, targets) VALUES (?, 'generating', ?)"
    ).run(projectId, JSON.stringify(targets));
    return getProbe(projectId);
}

export function setProbeQuestions(probeId, questions) {
    db.prepare("UPDATE placement_probes SET questions = ?, state = 'ready' WHERE id = ?")
        .run(JSON.stringify(questions), probeId);
    return hydrateProbe(probeRow.get(probeId));
}

export function failProbe(probeId, message) {
    db.prepare("UPDATE placement_probes SET state = 'failed', error = ? WHERE id = ?")
        .run(String(message || 'unknown error').slice(0, 500), probeId);
}

/**
 * Record one answer and re-derive the whole seeding from every answer so far.
 *
 * Not incremental: a later wrong answer can withdraw what an earlier correct one
 * vouched for. Cheap — arithmetic over a few thousand leaves.
 */
export function recordProbeAnswer(probeId, { questionIndex, correct, helped = false, response = undefined, timing = null }) {
    const probe = hydrateProbe(probeRow.get(probeId));
    if (!probe) throw new KeyedError('Probe not found');
    if (probe.state === 'done') throw new KeyedError('This probe is already finished');

    const question = probe.questions[questionIndex];
    if (!question) throw new Error(`No probe question at index ${questionIndex}`);

    const answers = probe.answers.filter(a => a.questionIndex !== questionIndex);
    // `helped`: given after Explain on the question. Answered, shown and
    // counted in the summary, and neither evidence nor a seed.
    answers.push({ questionIndex, correct: !!correct, at: new Date().toISOString(), ...(helped ? { helped: true } : {}) });
    db.transaction(() => {
        db.prepare('UPDATE placement_probes SET answers = ? WHERE id = ?')
            .run(JSON.stringify(answers), probeId);

        // Recorded as evidence, but outside the gate's raw-score clause (see
        // VALID_EVIDENCE_TYPES): one question per topic is not an assessment.
        // None for a question no verifier confirmed. A failed evidence write
        // does not lose the answer.
        let evidenceId = null;
        if (probeQuestionIsProof(question) && !helped) {
            try {
                evidenceId = recordPlacementEvidence(question.node_id, !!correct, question.type, probeId, questionIndex);
            } catch (err) {
                console.error('[Placement] failed to record evidence:', err.message);
            }
        }
        // A question answered again (the answer replaces the earlier one)
        // is a further row of the same attempt.
        const ref = `probe:${probeId}:${questionIndex}`;
        const index = db.prepare("SELECT COALESCE(MAX(answer_index) + 1, 0) AS n FROM answer_log WHERE surface = 'placement' AND attempt_id = ?").get(ref).n;
        logAnswers('placement', ref, [{
            index, nodeId: question.node_id, itemRef: ref, format: question.type ?? null,
            response: response === undefined ? null : response, verdict: verdictOf({ correct: !!correct }),
            measures: response === undefined ? null : measureAnswer(question, response),
            help: helped ? HELP.explain : HELP.none, ...readTiming(timing), evidenceId,
        }]);
    })();

    return applyProbeSeeds(probe.projectId, { ...probe, answers });
}

/**
 * May this probe question's answer seed a prior? Not when a verifier gave no
 * verdict (`verified: false`) or it is stamped `unverified`
 * (server/questionTrust.js).
 */
export function probeQuestionIsProof(q) {
    // A question the learner reported as wrong (server/itemReports.js) seeds
    // and blocks nothing, the same as one no verifier confirmed.
    return !!q && q.verified !== false && !isUnverified(q) && !q.reported;
}

/**
 * Evidence for a probe answer, written WITHOUT the BKT update: the seed already IS
 * this answer's contribution, and BKT on top would count it twice.
 */
/** Returns the evidence row's id. */
function recordPlacementEvidence(nodeId, correct, questionType, probeId, questionIndex) {
    // The probe and the question are named so a report on the question finds
    // this row again (server/itemReports.js).
    return db.prepare(`
        INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata)
        VALUES (?, 'placement', ?, 1, ?)
    `).run(nodeId, correct ? 1 : 0, JSON.stringify({ questionType, source: 'placement', probeId, questionIndex })).lastInsertRowid;
}

/**
 * Recompute every seed for this probe and write it. Idempotent.
 */
export function applyProbeSeeds(projectId, probe) {
    const sequence = leafSequence(projectId);
    const bySeq = new Map(sequence.map(l => [l.node_id, l.seq]));

    const results = probe.answers.map(a => {
        const q = probe.questions[a.questionIndex];
        // An unconfirmed question neither seeds nor blocks: it is not evidence
        // in either direction. Nor an answer given after Explain on it.
        if (!q || !probeQuestionIsProof(q) || a.helped) return null;
        return {
            node_id: q.node_id,
            seq: bySeq.get(q.node_id),
            correct: a.correct,
            questionType: q.type,
        };
    }).filter(r => r && Number.isFinite(r.seq));

    // Measured = evidence from anything but placement; the probe's own rows are
    // excluded or a topic would lose the seed its own answer just earned.
    const measured = new Set(db.prepare(`
        SELECT DISTINCT me.node_id
        FROM mastery_evidence me
        JOIN live_nodes n ON n.id = me.node_id
        WHERE n.project_id = ? AND me.evidence_type != 'placement'
    `).all(projectId).map(r => r.node_id));

    const seeds = computeSeeds(sequence, results, measured);

    // Withdraw first, or a seed a later wrong answer blocked would stay standing.
    withdrawPlacement(projectId, { except: seeds });

    let written = 0;
    for (const [nodeId, seed] of seeds) {
        const res = applySeededPrior(nodeId, 'placement', seed.prior, [{
            kind: seed.kind,
            via_node_id: seed.via,
            via_title: seed.viaTitle,
        }]);
        if (res.written) written++;
    }
    return { seeded: written, considered: seeds.size, answers: results.length };
}

/**
 * Clear placement seeds across a project. A transfer seed on the same node
 * stands. On a node the learner has answered since, `applySeededPrior` refuses,
 * so `forgetSeed` removes the seed and replays the answers without it; otherwise
 * a discarded placement would keep shortening that topic's lessons and schedule.
 */
export function withdrawPlacement(projectId, { except = null } = {}) {
    const rows = db.prepare(`
        SELECT nm.node_id FROM node_mastery nm
        JOIN nodes n /* with deleted */ ON n.id = nm.node_id
        WHERE n.project_id = ? AND nm.placement_prior IS NOT NULL
    `).all(projectId);
    let cleared = 0;
    for (const r of rows) {
        if (except && except.has(r.node_id)) continue;
        const res = applySeededPrior(r.node_id, 'placement', 0);
        if (res.written || (res.reason === 'measured' && forgetSeed(r.node_id, 'placement'))) cleared++;
    }
    return cleared;
}

/**
 * Whether the head starts moved any date on the plan.
 *
 * Nothing is written: topic dates are derived on read (`layTopicDates`,
 * server/scheduling.js) from the weights a head start sets. With `before` (a
 * layout read earlier) it compares against that; without, against the course
 * laid as if nothing were known. False when the course has no topic window or
 * nothing moved.
 *
 * @returns {boolean}
 */
export function relaySchedule(projectId, before = undefined) {
    const now = layTopicDates(projectId);
    if (!now) return false;
    const base = before === undefined ? layTopicDates(projectId, undefined, undefined, { headStarts: false }) : before;
    return sameLayout(now, base) === false;
}

const sameLayout = (a, b) => {
    if (!a || !b || a.size !== b.size) return !a && !b;
    for (const [id, d] of a) {
        const o = b.get(id);
        if (!o || o.start !== d.start || o.end !== d.end) return false;
    }
    return true;
};

/** Close the probe. A probe can be finished early — it seeds what it measured. */
export function finishProbe(probeId) {
    if (!probeRow.get(probeId)) throw new KeyedError('Probe not found');
    db.prepare("UPDATE placement_probes SET state = 'done', completed_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(probeId);
    const probe = hydrateProbe(probeRow.get(probeId));
    // Compared with the course laid without placement seeds: a project holds one
    // probe's seeds at a time, and other head starts (transfer) are kept.
    const rescheduled = probe
        ? relaySchedule(probe.projectId, layTopicDates(probe.projectId, undefined, undefined, { headStarts: 'transfer' }))
        : false;
    return { probe, summary: { ...summariseProbe(probe), rescheduled } };
}

/**
 * Discard a probe and everything it seeded: the head starts (answered topics
 * included) and the evidence rows. Time moved off the seeded topics returns on
 * the next read; `rescheduled` says whether any date moved (`relaySchedule`). A
 * review-sized lesson plan written for a vanished head start is re-planned by
 * the feed (`planIsStale` in feedGen.js).
 */
export function discardProbe(projectId) {
    const before = layTopicDates(projectId);
    const cleared = withdrawPlacement(projectId);
    // Deleted topics too: a restore must not bring back a head start the
    // learner discarded.
    db.prepare(`
        DELETE FROM mastery_evidence
        WHERE evidence_type = 'placement'
          AND node_id IN (SELECT id FROM nodes /* with deleted */ WHERE project_id = ?)
    `).run(projectId);
    db.prepare('DELETE FROM placement_probes WHERE project_id = ?').run(projectId);
    const rescheduled = relaySchedule(projectId, before);
    return { cleared, rescheduled };
}

/**
 * Counts only. The sentence is the client's (`PlacementModal`, `PlacementCard`):
 * written here it reached a translated screen in English.
 */
export function summariseProbe(probe) {
    if (!probe) return null;
    const answered = probe.answers.length;
    const correct = probe.answers.filter(a => a.correct).length;
    const seeded = db.prepare(`
        SELECT COUNT(*) AS n FROM node_mastery nm
        JOIN live_nodes n ON n.id = nm.node_id
        WHERE n.project_id = ? AND nm.placement_prior IS NOT NULL
    `).get(probe.projectId).n;
    return {
        answered,
        correct,
        total: probe.questions.length,
        topicsSeeded: seeded,
    };
}

export function getProbeById(probeId) {
    return hydrateProbe(probeRow.get(probeId));
}

// ---- authoring --------------------------------------------------------------
//
// One question per target, through the same gates as a feed question
// (`questionDefects`, then the cold-solve verifier). The stakes are higher here: a
// broken key silently decides, through propagation, how much of the course is taught.
// A target that cannot be authored soundly is DROPPED, shortening the probe rather
// than mismeasuring the course.

const AUTHOR_ATTEMPTS = 2;
const MAX_CONSECUTIVE_TRANSPORT_FAILURES = 2;

// Every third question is open: stronger evidence than multiple choice, but an AI
// grading call each.
function questionTypeFor(index) {
    return index % 3 === 2 ? 'short_answer' : 'multiple_choice';
}

function normalizeProbeQuestion(raw, type, nodeId = null) {
    if (!raw || typeof raw !== 'object') return null;
    const { tests_form: _claim, ...rest } = raw;
    const q = { ...rest, type };
    if (typeof q.question !== 'string' || !q.question.trim()) return null;
    // An open probe about a form may say so; the verifier settles it after.
    if (type !== 'multiple_choice' && readFormFlag(raw)) q.tests_form = true;

    if (type === 'multiple_choice') {
        const opts = Array.isArray(q.options)
            ? q.options.filter(o => typeof o === 'string' && o.trim())
            : [];
        if (opts.length < 2) return null;
        q.options = opts;
        if (!opts.includes(q.correct_answer)) {
            const match = optionMeant(opts, q.correct_answer);
            if (match === null) return null;      // cannot identify the key — drop, never guess
            q.correct_answer = match;
        }
        // Before the shuffle, while the model's own ordering still holds.
        q.explanation = sanitizeExplanation(q.explanation, q.options);
        for (let i = q.options.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [q.options[i], q.options[j]] = [q.options[j], q.options[i]];
        }
    } else {
        if (typeof q.correct_answer !== 'string' || !q.correct_answer.trim()) return null;
        q.explanation = sanitizeExplanation(q.explanation);
    }

    // A true/false would seed nothing yet spend a slot and mark its topic measured.
    if (q.type === 'true_false') return null;

    const defects = questionDefects(q, nodeId);
    if (defects.length) return { rejected: defects.join('; ') };
    return q;
}

/**
 * Author one probe question for one target.
 *
 * Returns the question, `null` when it could not be written soundly,
 * `{transportError}` when the model was unreachable, or `{unverified}` when the
 * verifier gave no verdict twice — the caller skips the target on all three
 * but stops the probe early on a run of the last two. Only an abort throws.
 */
export async function authorProbeQuestion(target, { signal, lang = null, index = 0 } = {}) {
    const type = questionTypeFor(index);
    const { text: context, manifest } = nodeContext(target.node_id, { call: 'placement.write', lessons: true });
    const source = questionSource(target.node_id);
    let priorFault = null;

    for (let attempt = 0; attempt < AUTHOR_ATTEMPTS; attempt++) {
        const { system, user } = AI_PROMPTS.placement_question(target.title, type, {
            context, phaseTitle: target.phase_title, lang, priorFault,
        });
        let parsed;
        let writer;
        try {
            // `operation: 'questions'` gives the longer time budget a thinking local
            // model needs and the `high` effort an answer key is written at.
            const resp = await generateResponse(user, system, [], {
                temperature: 0.4, signal, operation: 'questions', callId: 'placement.write', manifest,
            });
            // Read now, before the verifier answers: the model that wrote it.
            writer = aiProvenanceFields({ job: 'questions' }).model ?? null;
            if (!/\{[\s\S]*\}/.test(resp)) { priorFault = 'the reply contained no JSON object'; continue; }
            parsed = parseQuestionReply(resp);
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            // Not retried like a content failure: the same prompt carries no new
            // `priorFault` and would just pay the timeout twice.
            return { transportError: err.message };
        }

        const q = normalizeProbeQuestion(parsed, type, target.node_id);
        if (!q) { priorFault = 'the question had no identifiable answer key'; continue; }
        if (q.rejected) { priorFault = q.rejected; continue; }

        const locale = getNodeLanguage(target.node_id)?.code;
        let verdict = await verifyQuestion(target.title, q, { signal, source, locale });
        // No verdict is not a pass: ask once more, as the feed does.
        if (verdict.available === false) verdict = await verifyQuestion(target.title, q, { signal, source, locale });
        if (verdict.ok === false) { priorFault = verdict.reason; continue; }
        if (verdict.available === false) {
            // A probe answer SEEDS a prior, so a question no verifier confirmed
            // is not asked at all. Not re-authored either: another question would
            // meet the same verifier, and the caller stops the probe after two of
            // these in a row.
            console.warn(`[Placement] dropped target "${target.title}": the verifier gave no verdict (${verdict.reason})`);
            return { unverified: verdict.reason };
        }

        return {
            // A form flag the model added stands only if the verifier agreed.
            ...settleFormFlag(q, verdict),
            node_id: target.node_id,
            seq: target.seq,
            node_title: target.title,
            phase_title: target.phase_title,
            // Always true now (above); kept on the row because probes stored
            // before carry `false`, and `applyProbeSeeds` refuses to seed from
            // those.
            verified: true,
            // The model id alone, as a question's own claim is written
            // (courseFiles.js); the learner's flag says "Written by AI" from it.
            ...(writer ? { generated_by: writer } : {}),
        };
    }
    console.warn(`[Placement] dropped target "${target.title}": ${priorFault}`);
    return null;
}

/**
 * Author every question for a probe, in curriculum order, reporting progress.
 *
 * Serial: a local model is usually single-slot, so parallelism buys contention
 * (as in `embeddings.js` and `feedGen.js`).
 */
export async function generateProbeQuestions(probe, { emit, signal } = {}) {
    const lang = getProjectLanguage(probe.projectId);
    const questions = [];
    // As tools/quiz-audit.mjs: stop once the model stops answering. Two consecutive
    // transport failures at 300s each is already ten minutes.
    let consecutiveTransportFailures = 0;
    for (let i = 0; i < probe.targets.length; i++) {
        if (signal?.aborted) break;
        emit?.({ phase: 'authoring', written: questions.length, total: probe.targets.length });
        const q = await authorProbeQuestion(probe.targets[i], { signal, lang, index: i });
        // A verifier that gives no verdict twice running is as useless as a
        // model that stopped answering: every later question would be dropped
        // the same way.
        if (q?.transportError || q?.unverified) {
            if (++consecutiveTransportFailures >= MAX_CONSECUTIVE_TRANSPORT_FAILURES) {
                console.warn(`[Placement] stopping early — ${q.transportError ? 'the model stopped responding' : 'the verifier gives no verdict'}`);
                break;
            }
            continue;
        }
        consecutiveTransportFailures = 0;
        if (q) questions.push(q);
    }
    if (questions.length === 0) {
        failProbe(probe.id, 'no question could be written soundly');
        throw new KeyedError("The model couldn't write a good enough question. Try again, or start studying without a placement.");
    }
    setProbeQuestions(probe.id, questions);
    emit?.({ phase: 'ready', written: questions.length, total: probe.targets.length });
    return getProbe(probe.projectId);
}

/**
 * Grade one probe answer and fold it into the seeding.
 *
 * Graded on the server from the stored row: the verdict decides how much of the
 * course is taught, so the browser may not assert it.
 */
export async function answerProbeQuestion(probeId, questionIndex, userAnswer, { helped = false, timing = null } = {}) {
    const probe = getProbeById(probeId);
    if (!probe) throw new KeyedError('Probe not found');
    const q = probe.questions[questionIndex];
    if (!q) throw new Error(`No probe question at index ${questionIndex}`);

    let correct = false;
    let explanation = q.explanation || '';
    if (q.type === 'multiple_choice') {
        // A picked option is compared as it stands: with its "2." taken for an
        // enumerator, 2.5 and 3.5 were one answer.
        correct = (q.options ?? []).includes(userAnswer)
            ? picksKey(q.options, q.correct_answer, userAnswer)
            : normalizeChoice(userAnswer) === normalizeChoice(q.correct_answer);
    } else {
        const testsForm = formTested(q);
        const graded = await checkAnswerWithAI(q.question, q.correct_answer, String(userAnswer ?? ''), {
            testsForm, lang: getNodeLanguage(q.node_id),
        });
        // No verdict from the checker: nothing is recorded and nothing seeds,
        // the question stays unanswered and the learner may send it again.
        // The key stays hidden, so that answer is still their own.
        if (graderUnreached(graded) && !graded.correct) return { ungraded: true, correct: false, explanation: '', correctAnswer: '' };
        correct = !!graded.correct;
        if (graded.explanation) explanation = graded.explanation;
    }

    const seeding = recordProbeAnswer(probeId, { questionIndex, correct, helped, response: userAnswer ?? null, timing });
    return { correct, explanation, correctAnswer: q.correct_answer, seeding };
}
