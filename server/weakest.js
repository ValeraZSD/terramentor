// server/weakest.js — a course's weakest group of topics, and practice from it.
//
// The course page offers it as one button and the assistant can too. Nothing
// here scores a topic: the scores are the ones the app already shows
// (server/mastery.js), the questions are the topics' own saved ones
// (server/questionLog.js), and an answer is recorded as on any other page.
//
// A topic counts as weak when the learner answered at least FEW_ANSWERS
// questions on it, its score is under the course's line, its mastery check
// would not pass now, and it has a question to ask. So a topic nobody has
// studied yet is not weak, only new; one that passed and has faded is the
// recall round's (server/fading.js).
//
// A group is a course section, so it needs no model and no map. A topic alone
// in its section is read with the nearest section it shares with another weak
// one; the whole course is the group only when no section has two.

import db from './database.js';
import { statementCache } from './statements.js';
import { FEW_ANSWERS } from './evidenceTrail.js';
import { checkMasteryEligibility, PROVING_EVIDENCE_SQL } from './mastery.js';
import { projectTeaches } from './nodeRole.js';
import { banksOfProject, bankPartLookup, drawFromNode } from './questionLog.js';
import { isUnverified } from './questionTrust.js';
import { getGateConfig } from './settingsStore.js';
import { WORK_LEAF } from './today.js';
import { parseJsonText } from './jsonRepair.js';
import { spreadTopics } from './topicOrder.js';

/** Questions in one round, and the most topics it asks them from. */
const ROUND = 10;
const ROUND_TOPICS = 5;

const stmt = statementCache();

/**
 * @typedef {{ nodeId: number, title: string, status: string, parentId: number | null }} AnsweredTopic
 * @typedef {AnsweredTopic & { score: number, askable: (q: any) => boolean }} WeakTopic
 */

/**
 * Which of a topic's saved questions may be asked now. A topic still being
 * taught by a written lesson is asked only about the parts already read, as in
 * the stream (composeFeed).
 * @param {AnsweredTopic} topic
 * @returns {(question: any) => boolean}
 */
function askableNow(topic) {
    if (topic.status === 'completed') return () => true;
    const plan = stmt("SELECT content, meta FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1").get(topic.nodeId);
    const parts = plan ? parseJsonText(plan.content)?.parts?.length || 0 : 0;
    if (!parts) return () => true;
    const read = stmt("SELECT COUNT(*) AS c FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND status = 'consumed'").get(topic.nodeId).c;
    const partOf = bankPartLookup(parseJsonText(plan.meta), parts);
    return (question) => partOf({ question }) <= read;
}

/**
 * Every weak topic of a course, weakest first; none when fewer than `least`.
 * @param {number} projectId
 * @param {ReturnType<typeof getGateConfig>} gate
 * @returns {WeakTopic[]}
 */
function weakTopics(projectId, gate, least = 1) {
    if (!projectTeaches(projectId)) return [];
    const answered = stmt(`
        SELECT n.id AS nodeId, n.title, n.status, n.parent_id AS parentId
        FROM live_nodes n
        WHERE n.project_id = ? AND ${WORK_LEAF} AND COALESCE(n.status, 'not_started') <> 'skipped'
          AND (SELECT SUM(total) FROM mastery_evidence WHERE node_id = n.id AND ${PROVING_EVIDENCE_SQL}) >= ?
    `).all(projectId, FEW_ANSWERS);
    if (answered.length < least) return [];
    /** @type {WeakTopic[]} */
    const low = [];
    for (const topic of answered) {
        const { eligible, shown_score: score } = checkMasteryEligibility(topic.nodeId, gate.threshold, gate.checkPass);
        if (eligible || score >= gate.threshold) continue;
        low.push({ ...topic, score, askable: askableNow(topic) });
    }
    // The saved questions are read last: most of a course is not low.
    if (low.length < Math.max(least, 1)) return [];
    const banks = banksOfProject(projectId);
    return low.filter(t => banks.get(t.nodeId)?.some((/** @type {any} */ b) => !isUnverified(b.question) && t.askable(b.question))).sort((a, b) => a.score - b.score || a.nodeId - b.nodeId);
}

/**
 * Each topic's sections, the nearest first.
 * @param {number} projectId
 * @returns {(topic: AnsweredTopic) => number[]}
 */
function sectionsAbove(projectId) {
    const parents = new Map(stmt('SELECT id, parent_id FROM live_nodes WHERE project_id = ?').all(projectId).map((/** @type {any} */ n) => [n.id, n.parent_id]));
    return (topic) => {
        /** @type {number[]} */
        const up = [];
        for (let id = topic.parentId; id != null && !up.includes(id); id = parents.get(id) ?? null) up.push(id);
        return up;
    };
}

/**
 * The course's weakest group: at least two weak topics of one section, the
 * section with the lowest average score. Null when the course has none.
 * `section` is null for the whole course.
 * @param {number} projectId
 * @returns {{ section: number | null, title: string | null, topics: { nodeId: number, title: string }[] } | null}
 */
export function weakestGroup(projectId, gate = getGateConfig()) {
    const weak = weakTopics(projectId, gate, 2);
    if (weak.length < 2) return null;
    const sections = weak.map(sectionsAbove(projectId));
    const under = (/** @type {number} */ section) => weak.filter((_, i) => sections[i].includes(section));
    // Each topic goes to the nearest section it shares with another weak one.
    /** @type {Map<number, WeakTopic[]>} */
    const groups = new Map();
    weak.forEach((topic, i) => {
        const section = sections[i].find(s => under(s).length > 1);
        if (section !== undefined) groups.set(section, [...(groups.get(section) ?? []), topic]);
    });
    const average = (/** @type {WeakTopic[]} */ topics) => topics.reduce((sum, t) => sum + t.score, 0) / topics.length;
    const [found] = [...groups].filter(([, topics]) => topics.length > 1).sort(([, a], [, b]) => average(a) - average(b));
    if (!found) return { section: null, title: null, topics: named(weak) };
    // Named as the round asks them: with the weak topics of sections inside this one.
    return { section: found[0], title: titleOf(found[0]), topics: named(under(found[0])) };
}

const titleOf = (/** @type {number | null} */ section) => (section == null ? null : stmt('SELECT title FROM live_nodes WHERE id = ?').get(section)?.title ?? null);
const named = (/** @type {WeakTopic[]} */ topics) => topics.slice(0, ROUND_TOPICS).map(({ nodeId, title }) => ({ nodeId, title }));

/**
 * Practice from the weak topics under a section (null: the whole course):
 * `rounds` rounds, less the `held` questions the page already has
 * (`quizId:index`). The weakest topics are asked, in turns, and their questions
 * are mixed (server/topicOrder.js). `left`: how many another round could ask.
 * @param {number} projectId
 * @param {{ section?: number | null, rounds?: number, held?: Set<string>, gate?: ReturnType<typeof getGateConfig> }} [opts]
 */
export function weakestRound(projectId, { section = null, rounds = 1, held = new Set(), gate = getGateConfig() } = {}) {
    // A section deleted since: the whole course.
    if (section != null && !stmt('SELECT 1 FROM live_nodes WHERE id = ? AND project_id = ?').get(section, projectId)) section = null;
    const above = sectionsAbove(projectId);
    const weak = weakTopics(projectId, gate).filter(t => section == null || above(t).includes(section));
    const drawn = weak.slice(0, ROUND_TOPICS).map(topic => ({
        topic,
        questions: drawFromNode(topic.nodeId, Infinity, { exclude: held, only: topic.askable }).questions,
        asked: 0,
    }));
    const ready = drawn.reduce((n, d) => n + d.questions.length, 0);
    const count = Math.min(ready, Math.max(0, rounds * ROUND - held.size));
    for (let n = 0; n < count;) {
        for (const d of drawn) if (n < count && d.asked < d.questions.length) { d.asked++; n++; }
    }
    const questions = spreadTopics(drawn.map(d => d.questions.slice(0, d.asked).map(pick => ({ nodeId: d.topic.nodeId, nodeTitle: d.topic.title, ...pick }))));
    return { section, title: titleOf(section), topics: named(weak), left: ready - count, questions };
}
