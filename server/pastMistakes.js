// The learner's own wrong answers over the past weeks (the `past_mistakes`
// lookup in server/aiTools.js).
//
// The page the learner stands on shows the assistant the last misses on THAT
// topic (server/pageContext.js). A habit does not stay on one topic: someone
// who writes 7·log 150 for 7^x = 150 treats the base as a coefficient, and does
// it again on the next exponential equation and in the decay topic of another
// course. One mistake at a time, the assistant fixes one question at a time;
// with the list, it can name the step that keeps going wrong.
//
// Two records, both written by the app when the answer was graded, so this is
// what actually happened and never what a model assumes happened:
//
//   - the feed's consumed questions (`feed_items.result` = {correct, answer}).
//     The feed keeps an answered question 30 days, and not past the end of its
//     topic (database.js sweeps both), so the count beside the list is read
//     from the evidence rows, which are kept: the list may be the shorter. An
//     answer after Explain, or to a question no verifier confirmed, writes no
//     evidence (feed.js): it is listed, and the count line says it is not in it;
//   - a graded mastery check or quiz's kept review (server/sittingReview.js),
//     the missed questions only, with a reported question already taken out.
//
// A reported question counts neither way, here as on every screen. READ-ONLY.
import db from './database.js';
import { ambiguousProjectText, findProject } from './projectState.js';
import { getSittingReview } from './sittingReview.js';
import { missedOf, reviewItems, shownAnswer, shownKey } from './checkFeedback.js';

/** How many wrong answers one lookup lists, newest first. */
export const MISTAKES_LISTED = 15;
/** How far back the feed's answers are kept (database.js sweeps older ones). */
export const FEED_DAYS_KEPT = 30;
const SITTINGS_READ = 12;
// Wrong answers only, so a month of right ones never pushes them out.
const FEED_MISSES_READ = 200;
const STEM_CHARS = 300;
const ANSWER_CHARS = 160;
const WHY_CHARS = 200;

const clip = (v, n) => {
    const s = String(v ?? '').replace(/\s+/g, ' ').trim();
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const said = (v) => (Array.isArray(v) ? v.join(' → ') : String(v ?? ''));
const dayOf = (stamp) => String(stamp ?? '').replace(' ', 'T').slice(0, 10);
const KIND_WORDS = { quiz: 'practice quiz', mastery_check: 'mastery check', mock: 'mock exam', paper: 'paper exercise', placement: 'placement' };

/**
 * What the argument names: the whole library, one project, or one topic (with
 * everything under it, for a section).
 *
 * @returns {{ scope: 'all'|'project'|'topic', label: string, projectId?: number, nodeId?: number }
 *   | { notFound: string, summary: string }} `notFound` is told to the model
 *   (what to ask for instead), never shown on a screen
 */
export function mistakesScope(query) {
    const q = String(query ?? '').trim().replace(/^["“']+|["”'.]+$/g, '');
    if (!q || /^(all|everything|library|all projects|whole library)$/i.test(q)) return { scope: 'all', label: 'the whole library' };
    const topic = /^(?:topic|node|nodeid)\s*#?\s*(\d{1,9})$/i.exec(q);
    if (topic) {
        const node = db.prepare('SELECT id, title FROM live_nodes nodes WHERE id = ?').get(Number(topic[1]));
        if (!node) return { notFound: `There is no topic with nodeId ${topic[1]}.`, summary: 'no such topic' };
        return { scope: 'topic', label: node.title, nodeId: node.id };
    }
    const { project, candidates } = findProject(q);
    if (candidates.length) return { notFound: ambiguousProjectText(q, candidates), summary: `${candidates.length} projects match` };
    if (!project) return { notFound: `There is no project matching "${q}". Ask for "all", a projectId, or "topic N".`, summary: 'no such project' };
    return { scope: 'project', label: project.name, projectId: project.id };
}

/** The node ids a scope covers, as SQL over `live_nodes n` and its parameters. */
function scopeFilter(s) {
    if (s.scope === 'project') return { sql: 'n.project_id = ?', params: [s.projectId] };
    if (s.scope === 'topic') {
        return {
            sql: `n.id IN (WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT c.id FROM live_nodes c JOIN sub ON c.parent_id = sub.id) SELECT id FROM sub)`,
            params: [s.nodeId],
        };
    }
    return { sql: '1 = 1', params: [] };
}

/** The feed's answers in scope over its kept window that counted toward mastery: how many, and how many wrong. */
function feedTally(filter, sinceIso) {
    const row = db.prepare(`
        SELECT COUNT(*) AS answered, SUM(CASE WHEN me.score < me.total THEN 1 ELSE 0 END) AS wrong
        FROM mastery_evidence me JOIN live_nodes n ON n.id = me.node_id
        WHERE ${filter.sql} AND me.total > 0
          AND json_extract(me.metadata, '$.source') = 'feed'
          AND json_extract(me.metadata, '$.ghost') IS NULL
          AND strftime('%Y-%m-%dT%H:%M:%SZ', me.created_at) >= ?
    `).get(...filter.params, sinceIso);
    return { answered: row?.answered || 0, wrong: row?.wrong || 0 };
}

function feedMisses(filter, sinceIso) {
    const rows = db.prepare(`
        SELECT f.content, f.result, f.consumed_at AS at, n.id AS nodeId, n.title, p.name AS projectName
        FROM feed_items f
        JOIN live_nodes n ON n.id = f.node_id
        JOIN live_projects p ON p.id = n.project_id
        WHERE ${filter.sql} AND f.kind = 'question' AND f.status = 'consumed' AND f.result IS NOT NULL
          AND f.consumed_at >= ?
          AND (CASE WHEN json_valid(f.result) THEN json_extract(f.result, '$.correct') END) = 0
        ORDER BY f.consumed_at DESC LIMIT ${FEED_MISSES_READ}
    `).all(...filter.params, sinceIso);
    const out = [];
    for (const r of rows) {
        let res = null, q = null;
        try { res = JSON.parse(r.result); q = JSON.parse(r.content); } catch { continue; }
        if (!res || res.correct !== false || res.reported || !q?.question) continue;
        // An open answer the grader never judged is not a wrong one (feed.js
        // writes it no evidence either).
        if (res.gradedBy === 'fallback') continue;
        out.push({
            at: r.at, day: dayOf(r.at), nodeId: r.nodeId, title: r.title, projectName: r.projectName,
            helped: res.helped === true,
            where: res.helped === true ? 'feed question, answered after asking for an explanation' : 'feed question',
            question: clip(String(q.question).replace(/```[\s\S]*?```/g, '[diagram]'), STEM_CHARS),
            // Both read back as the result screen showed them (a sequence as its steps).
            answer: clip(said(shownAnswer(q, res.answer)), ANSWER_CHARS),
            key: clip(said(shownKey(q)), ANSWER_CHARS),
            why: clip(q.explanation, WHY_CHARS),
        });
    }
    return out;
}

function sittingMisses(filter) {
    const ids = db.prepare(`
        SELECT sr.evidence_id AS id, p.name AS projectName
        FROM sitting_reviews sr
        JOIN mastery_evidence me ON me.id = sr.evidence_id
        JOIN live_nodes n ON n.id = me.node_id
        JOIN live_projects p ON p.id = n.project_id
        WHERE ${filter.sql} AND me.score < me.total
        ORDER BY me.created_at DESC, me.id DESC LIMIT ${SITTINGS_READ}
    `).all(...filter.params);
    const out = [];
    for (const { id, projectName } of ids) {
        const review = getSittingReview(id);
        if (!review) continue;
        const where = `${KIND_WORDS[review.kind] || review.kind} (${review.score} of ${review.total})`;
        for (const m of missedOf(reviewItems(review))) {
            out.push({
                at: review.at, day: dayOf(review.at), nodeId: review.nodeId, title: review.nodeTitle, projectName, where,
                question: clip(String(m.question).replace(/```[\s\S]*?```/g, '[diagram]'), STEM_CHARS),
                answer: clip(m.answer, ANSWER_CHARS),
                key: clip(m.correctAnswer, ANSWER_CHARS),
                why: clip(m.explanation, WHY_CHARS),
            });
        }
    }
    return out;
}

/**
 * The lookup's answer: the wrong answers in scope, newest first, with a count
 * per topic so a repeat is visible at a glance.
 *
 * @param {string} query  all | a project's id or name | "topic N"
 * @param {{ now?: number }} [opts]
 * @returns {{ context: string, count: number, label?: string, summary: string }}
 */
export function pastMistakes(query, { now = Date.now() } = {}) {
    const s = mistakesScope(query);
    if (s.notFound) return { context: s.notFound, count: 0, summary: s.summary };
    const filter = scopeFilter(s);
    const sinceIso = new Date(now - FEED_DAYS_KEPT * 86400_000).toISOString();
    const tally = feedTally(filter, sinceIso);
    const feed = feedMisses(filter, sinceIso);
    const all = [...feed, ...sittingMisses(filter)]
        .sort((a, b) => (String(b.at) > String(a.at) ? 1 : String(b.at) < String(a.at) ? -1 : 0));
    const listed = all.slice(0, MISTAKES_LISTED);
    const header = `WRONG ANSWERS in ${s.scope === 'topic' ? `the topic "${s.label}"` : s.scope === 'project' ? `the project "${s.label}"` : s.label}, newest first.`;
    const rate = (tally.answered
        ? `Learning-feed answers that counted toward mastery over the last ${FEED_DAYS_KEPT} days: ${tally.wrong} wrong of ${tally.answered}.`
        : `No learning-feed answer counted toward mastery over the last ${FEED_DAYS_KEPT} days.`)
        + (feed.length ? ' An answer given after asking for an explanation, or to a practice question not yet verified, is listed below but not counted there.' : '');
    if (!listed.length) {
        return {
            context: `${header}\n${rate}\nNo wrong answer is on record here (feed questions are kept ${FEED_DAYS_KEPT} days and only while their topic is open; checks and quizzes keep their review). Say so; do not invent past mistakes.`,
            count: 0, label: s.label, summary: 'no wrong answers',
        };
    }
    // Per topic by its id: two courses' "Introduction" are two topics.
    const byTopic = new Map();
    for (const m of all) {
        const t = byTopic.get(m.nodeId) || { title: m.title, n: 0 };
        t.n++;
        byTopic.set(m.nodeId, t);
    }
    const titles = [...byTopic.values()].map(t => t.title);
    const perTopic = [...byTopic].sort((a, b) => b[1].n - a[1].n).slice(0, 8)
        .map(([id, t]) => `${clip(t.title, 60)}${titles.filter(x => x === t.title).length > 1 ? ` (nodeId ${id})` : ''} ${t.n}`).join(', ');
    const lines = [
        header,
        rate,
        `Wrong answers on record: ${all.length}${all.length > listed.length ? ` (the ${listed.length} newest listed)` : ''}. Per topic: ${perTopic}.`,
        'Look for the SAME step going wrong across them and name it; quote their answer as they gave it. The app marked each of these wrong, and the learner has already seen the right answer.',
        '',
    ];
    listed.forEach((m, i) => {
        lines.push(`${i + 1}. ${m.day} · ${m.title} (nodeId ${m.nodeId}${s.scope === 'all' ? `, ${clip(m.projectName, 50)}` : ''}) · ${m.where}`);
        lines.push(`   Asked: ${m.question}`);
        lines.push(`   They answered: ${m.answer || '(left blank)'}`);
        if (m.key) lines.push(`   Right answer: ${m.key}`);
        if (m.why) lines.push(`   Why: ${m.why}`);
    });
    if (feed.filter(m => !m.helped).length < tally.wrong) lines.push('', `(${tally.wrong} feed answers were wrong but fewer are listed: a finished topic's feed questions are no longer kept.)`);
    return { context: lines.join('\n'), count: listed.length, label: s.label, summary: `${listed.length} wrong answer${listed.length === 1 ? '' : 's'}` };
}
