// server/completionScene.js: the walk through a finished course, in the order it happened.
//
// What the globe on the finished-course screen draws and `projectCompletion` does
// not carry: every topic in the order it was finished, and every calendar day with
// how much was studied. Asked for only when the globe is about to be drawn.
//
// The same rules as `server/completion.js`, and its numbers: nothing is estimated.
// A topic nobody timed has `ms: null`, a topic with no date has `day: null`, and
// the bars are time only when the study clock saw the whole course.

import db from './database.js';
import { activityRows, projectCompletion } from './completion.js';
import { WORK_LEAF } from './today.js';
import { learnerTimeZone, minuteDates } from './studyDay.js';
import { hourDate } from './studyTime.js';

const DAY_MS = 86_400_000;

/** @typedef {{ id: number, parent_id: number | null, title: string, position: number }} NodeRow */
/** @typedef {{ id: number, status: string, at: string | null }} TopicRow */
/** @typedef {{ id: number, at: string | null }} CardRow */
/** @typedef {ReturnType<typeof prepare>} Statements */

/** @type {Statements | null} */
let stmts = null;
const statements = () => (stmts ??= prepare());

function prepare() {
    /** @param {string} col */
    const stamp = (col) => `strftime('%Y-%m-%dT%H:%M:%f', ${col})`;
    // When a card was met here: its first review of all, if it was new to it. One
    // that came with a history was met somewhere else (the rule of `CARD_MET` in pace.js).
    const metHere = `CASE WHEN MIN(${stamp('rl.reviewed_at')})
        = MIN(CASE WHEN rl.source = 'app' AND COALESCE(rl.state_before, 0) = 0 THEN ${stamp('rl.reviewed_at')} END)
        THEN MIN(${stamp('rl.reviewed_at')}) END`;
    return {
        nodes: db.prepare(`
            SELECT id, parent_id, title, position FROM live_nodes
            WHERE project_id = ? AND is_note = 0
            ORDER BY position, id
        `),
        // A topic closed by meeting its cards has no `completed_at`: it was
        // finished when its last new card was met. One marked finished with no
        // date (an imported course) has none: a later review did not finish it.
        // Nor did a review finish one that was skipped.
        topics: db.prepare(`
            SELECT n.id AS id, n.status AS status,
                   CASE WHEN n.completed_at IS NOT NULL OR n.status IN ('completed', 'skipped') THEN ${stamp('n.completed_at')} ELSE (
                       SELECT MAX(met.at) FROM (
                           SELECT ${metHere} AS at
                           FROM review_log rl JOIN live_flashcards f ON f.id = rl.card_id
                           WHERE f.node_id = n.id
                           GROUP BY rl.card_id
                       ) met
                   ) END AS at
            FROM live_nodes n
            WHERE n.project_id = ? AND ${WORK_LEAF}
        `),
        topicTime: db.prepare(`
            SELECT st.node_id AS id, SUM(st.active_ms) AS ms
            FROM study_time st JOIN live_nodes n ON n.id = st.node_id
            WHERE n.project_id = ?
            GROUP BY st.node_id
        `),
        // Null for a card met somewhere else.
        cards: db.prepare(`
            SELECT f.id AS id, ${metHere} AS at
            FROM live_flashcards f
            JOIN live_nodes n ON n.id = f.node_id
            LEFT JOIN review_log rl ON rl.card_id = f.id
            WHERE n.project_id = ? AND f.review_count > 0 AND f.last_reviewed IS NOT NULL
            GROUP BY f.id
        `),
    };
}

/**
 * Dated rows oldest first, then the undated ones in the order they came.
 * @param {TopicRow} a
 * @param {TopicRow} b
 */
const byTime = (a, b) => (a.at === b.at ? 0 : a.at === null ? 1 : b.at === null ? -1 : a.at < b.at ? -1 : 1);

/**
 * Every node's place when the outline is read from top to bottom.
 * @param {NodeRow[]} nodes
 * @returns {Map<number, number>}
 */
function outlineOrder(nodes) {
    const ids = new Set(nodes.map(n => n.id));
    /** @type {Map<number | null, number[]>} */
    const children = new Map();
    for (const n of nodes) {
        const parent = n.parent_id !== null && ids.has(n.parent_id) ? n.parent_id : null;
        const siblings = children.get(parent);
        if (siblings) siblings.push(n.id);
        else children.set(parent, [n.id]);
    }
    const order = new Map();
    const waiting = [...(children.get(null) || [])].reverse();
    for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
        order.set(id, order.size);
        for (const child of [...(children.get(id) || [])].reverse()) waiting.push(child);
    }
    return order;
}

/**
 * @param {Statements} s
 * @param {number} id
 * @param {boolean} timed  the study clock saw the whole course
 */
function finishedTopics(s, id, timed) {
    const nodes = /** @type {NodeRow[]} */ (s.nodes.all(id));
    const byId = new Map(nodes.map(n => [n.id, n]));
    /** @param {NodeRow | undefined} node */
    const above = (node) => (node?.parent_id ? byId.get(node.parent_id) : undefined);
    const order = outlineOrder(nodes);
    /** @param {number} node */
    const at = (node) => order.get(node) ?? 0;
    const spent = new Map(/** @type {{ id: number, ms: number }[]} */ (s.topicTime.all(id)).map(r => [r.id, r.ms]));
    const dayOf = minuteDates();
    const rows = /** @type {TopicRow[]} */ (s.topics.all(id)).sort((a, b) => at(a.id) - at(b.id));
    const place = new Map(rows.map((r, i) => [r.id, i]));
    const headings = new Set();
    const topics = rows.sort(byTime).map(r => {
        const node = byId.get(r.id);
        const section = above(node);
        for (let up = section; up && !headings.has(up.id); up = above(up)) headings.add(up.id);
        return {
            id: r.id,
            title: node?.title ?? '',
            section: section?.title ?? null,
            sectionId: section?.id ?? null,
            order: place.get(r.id),
            day: r.at ? dayOf(r.at.slice(0, 16)) : null,
            // No time on a topic the clock did not see is not "no time spent".
            ms: spent.get(r.id) ?? (timed ? 0 : null),
            skipped: r.status === 'skipped',
        };
    });
    return { topics, headings: [...headings].sort((a, b) => at(a) - at(b)) };
}

/**
 * A deck's met cards, counted by the day they were first met here; the ones met elsewhere come first, with no day.
 * @param {Statements} s
 * @param {number} id
 */
function metCards(s, id) {
    const dayOf = minuteDates();
    const perDay = new Map();
    for (const card of /** @type {CardRow[]} */ (s.cards.all(id))) {
        const day = card.at ? dayOf(card.at.slice(0, 16)) : null;
        perDay.set(day, (perDay.get(day) || 0) + 1);
    }
    return [...perDay].map(([day, n]) => ({ day, n }))
        .sort((a, b) => (a.day === null ? -1 : b.day === null ? 1 : a.day < b.day ? -1 : 1));
}

/**
 * Every calendar day from the first to the last, the days without study with 0.
 * @param {{ minutes: { at: string, n: number }[], hours: { hour: string, ms: number }[] }} rows
 * @param {{ firstDay: string, lastDay: string }} span
 * @param {'time' | 'count'} measure
 * @param {string} timeZone
 */
function everyDay({ minutes, hours }, span, measure, timeZone) {
    const dayOf = minuteDates(timeZone);
    const value = new Map();
    if (measure === 'time') {
        for (const r of hours) {
            const day = hourDate(r.hour, timeZone);
            value.set(day, (value.get(day) || 0) + r.ms);
        }
    }
    for (const r of minutes) {
        const day = dayOf(r.at);
        // A day something was done on is never a day without study.
        value.set(day, measure === 'time' ? Math.max(value.get(day) || 0, 1) : (value.get(day) || 0) + r.n);
    }
    if (measure === 'count') {
        // Nor is a day that was only read on: the clock saw it, so it has the shortest bar.
        for (const r of hours) {
            const day = hourDate(r.hour, timeZone);
            if (r.ms > 0 && !value.has(day)) value.set(day, 0.01);
        }
    }
    const out = [];
    for (let ms = Date.parse(`${span.firstDay}T00:00:00Z`); ms <= Date.parse(`${span.lastDay}T00:00:00Z`); ms += DAY_MS) {
        const day = new Date(ms).toISOString().slice(0, 10);
        out.push({ day, value: value.get(day) || 0 });
    }
    return out;
}

/**
 * The walk through one course, or null for an unknown project. A course with
 * something still open (a topic added since the summary was read) has no walk.
 * @param {number | string} projectId
 */
export function completionScene(projectId) {
    const id = Number(projectId);
    const summary = projectCompletion(id);
    if (!summary) return null;
    if (!summary.complete) return { topics: [], headings: [], cards: null, measure: 'count', days: [] };

    const s = statements();
    const timeZone = learnerTimeZone();
    const { work, span, time } = summary;
    const timed = !!time && !time.partial;
    const measure = timed ? 'time' : 'count';
    const rows = activityRows(id);
    const course = work.topics.total > 0 ? finishedTopics(s, id, timed) : { topics: [], headings: [] };
    // Every topic was skipped, or one topic holds the whole deck and was closed
    // by its cards: what was finished is the cards.
    const deck = work.cards.met > 0 && (course.topics.every(t => t.skipped)
        || (course.topics.length === 1 && !work.topics.completed));
    const { topics, headings } = deck ? { topics: [], headings: [] } : course;

    return {
        topics,
        headings,
        cards: deck ? metCards(s, id) : null,
        measure,
        days: span ? everyDay(rows, span, measure, timeZone) : [],
    };
}
