/**
 * READY TO PROVE: what a past-due topic is called when the learner already
 * knows it.
 *
 * Overdue tells a learner to study; for a topic they already know, what is left
 * is the proof. So such a topic says "ready to prove", with the mastery check
 * beside the words.
 *
 * Only the words change. The topic stays open and behind schedule wherever the
 * app counts (pace, feed urgency, "Next up", overdue counts). A reader that
 * ranks or counts keeps its overdue query; a reader that tells the learner asks
 * this module per row.
 *
 * The rule, mirrored by `isReadyToProve` in src/utils/tree.ts:
 *
 *   an open topic (not completed, not skipped)
 *   AND its end date is before today
 *   AND the mastery gate would pass it now (`checkMasteryEligibility` at the
 *   configured threshold and pass mark).
 *
 * No second threshold: ready is exactly "Complete would not be stopped by the
 * gate". So a seeded prior alone is never readiness, nor are card ratings or
 * drills alone.
 *
 * Only for a `WORK_LEAF`, the rule the draw refuses by (`masteryCheckTarget`):
 * a section has no check to offer and stays overdue.
 *
 * today.js imports this module and this module imports `WORK_LEAF` from
 * today.js. Each uses the other only inside functions, which keeps the cycle
 * safe: a top-level read on either side is a TDZ error.
 * Guard: tools/ready-to-prove-gates.mjs.
 */

import db from './database.js';
import { checkMasteryEligibility } from './mastery.js';
import { getGateConfig } from './settingsStore.js';
import { WORK_LEAF } from './today.js';

const CLOSED = new Set(['completed', 'skipped']);

// One read answers every question asked before the gate's own: is it a topic,
// does it have a mastery row, does it have evidence. Prepared on first use
// (WORK_LEAF comes through the cycle above).
let candidateStmt = null;
const candidate = (nodeId) => (candidateStmt ??= db.prepare(`
    SELECT (${WORK_LEAF}) AS work,
           EXISTS (SELECT 1 FROM node_mastery WHERE node_id = n.id) AS measured,
           EXISTS (SELECT 1 FROM mastery_evidence WHERE node_id = n.id) AS answered
    FROM live_nodes n WHERE n.id = ?
`)).get(Number(nodeId));

/**
 * Would the mastery gate pass this topic now? Before asking, the node must be a
 * topic with a `node_mastery` row and evidence: the gate says no without
 * evidence anyway, and its reader writes an empty `node_mastery` row where none
 * exists, which a page that merely lists topics must not do.
 */
export function canProve(nodeId, gate = getGateConfig()) {
    const c = candidate(nodeId);
    if (!c || !c.work || !c.measured || !c.answered) return false;
    return !!checkMasteryEligibility(nodeId, gate.threshold, gate.checkPass).eligible;
}

/**
 * The rule. `node` is a topic row: `id` (or `nodeId`), `status`,
 * `scheduled_end`. `today` is `YYYY-MM-DD` (UTC).
 * Never fires in a course with a window: no open topic there is dated before
 * today (server/topicDates.js); the plan panel's placement is the offer for a
 * learner who is behind.
 */
export function isReadyToProve(node, today, gate = getGateConfig()) {
    if (!node || CLOSED.has(node.status)) return false;
    if (!node.scheduled_end || !(node.scheduled_end < today)) return false;
    return canProve(node.id ?? node.nodeId, gate);
}
