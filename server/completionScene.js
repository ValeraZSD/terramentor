// server/completionScene.js: the walk through a finished course, in the order it happened.
//
// What the globe on the finished-course screen draws and `projectCompletion` does
// not carry: every topic in the order it was finished, every calendar day with how
// much was studied, and, for a course done in one day, its hours or minutes.
// Asked for only when the globe is about to be drawn.
//
// The same rules as `server/completion.js`, and its numbers: nothing is estimated.
// A topic nobody timed has `ms: null`, a topic with no date has `day: null`, and
// the bars are time only when the study clock saw the whole course.

import db from './database.js';
import { activityRows, projectCompletion } from './completion.js';
import { WORK_LEAF } from './today.js';
import { learnerTimeZone, localClock, localDate, minuteDates } from './studyDay.js';
import { hourDate } from './studyTime.js';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** Minutes per bar for a sitting told in minutes; the first that gives at most `MAX_MINUTE_BARS` wins. */
const MINUTE_STEPS = [1, 2, 5, 10];
const MAX_MINUTE_BARS = 12;
/** Fewer bars than this show nothing an hour would not. */
const MIN_MINUTE_BARS = 3;

let stmts = null;
function statements() {
    if (stmts) return stmts;
    const stamp = (col) => `strftime('%Y-%m-%dT%H:%M:%f', ${col})`;
    stmts = {
        nodes: db.prepare(`
            SELECT id, parent_id, title, position FROM live_nodes
            WHERE project_id = ? AND is_note = 0
            ORDER BY position, id
        `),
        // A topic closed by meeting its cards has no `completed_at`: it was
        // finished when its last new card was met.
        topics: db.prepare(`
            SELECT n.id AS id, n.status AS status,
                   COALESCE(${stamp('n.completed_at')}, (
                       SELECT MAX(met.at) FROM (
                           SELECT MIN(${stamp('rl.reviewed_at')}) AS at
                           FROM review_log rl JOIN live_flashcards f ON f.id = rl.card_id
                           WHERE f.node_id = n.id AND rl.source = 'app'
                           GROUP BY rl.card_id
                       ) met
                   )) AS at
            FROM live_nodes n
            WHERE n.project_id = ? AND ${WORK_LEAF}
        `),
        topicTime: db.prepare(`
            SELECT st.node_id AS id, SUM(st.active_ms) AS ms
            FROM study_time st JOIN live_nodes n ON n.id = st.node_id
            WHERE n.project_id = ?
            GROUP BY st.node_id
        `),
        // The first review in this app; null for a card met somewhere else.
        cards: db.prepare(`
            SELECT f.id AS id, MIN(CASE WHEN rl.source = 'app' THEN ${stamp('rl.reviewed_at')} END) AS at
            FROM live_flashcards f
            JOIN live_nodes n ON n.id = f.node_id
            LEFT JOIN review_log rl ON rl.card_id = f.id
            WHERE n.project_id = ? AND f.review_count > 0 AND f.last_reviewed IS NOT NULL
            GROUP BY f.id
        `),
    };
    return stmts;
}

/** Dated rows oldest first, then the undated ones in the order they came. */
const byTime = (a, b) => (a.at === b.at ? 0 : a.at === null ? 1 : b.at === null ? -1 : a.at < b.at ? -1 : 1);

/** Every node's place when the outline is read from top to bottom. */
function outlineOrder(nodes) {
    const ids = new Set(nodes.map(n => n.id));
    const children = new Map();
    for (const n of nodes) {
        const parent = ids.has(n.parent_id) ? n.parent_id : null;
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(n.id);
    }
    const order = new Map();
    const waiting = [...(children.get(null) || [])].reverse();
    while (waiting.length) {
        const id = waiting.pop();
        order.set(id, order.size);
        for (const child of [...(children.get(id) || [])].reverse()) waiting.push(child);
    }
    return order;
}

function finishedTopics(s, id, timed) {
    const nodes = s.nodes.all(id);
    const byId = new Map(nodes.map(n => [n.id, n]));
    const order = outlineOrder(nodes);
    const spent = new Map(s.topicTime.all(id).map(r => [r.id, r.ms]));
    const dayOf = minuteDates();
    const rows = s.topics.all(id).sort((a, b) => order.get(a.id) - order.get(b.id));
    const place = new Map(rows.map((r, i) => [r.id, i]));
    const headings = new Set();
    const topics = rows.sort(byTime).map(r => {
        const node = byId.get(r.id);
        const section = byId.get(node.parent_id);
        for (let up = section; up && !headings.has(up.id); up = byId.get(up.parent_id)) headings.add(up.id);
        return {
            id: r.id,
            title: node.title,
            section: section?.title ?? null,
            sectionId: section?.id ?? null,
            order: place.get(r.id),
            day: r.at ? dayOf(r.at.slice(0, 16)) : null,
            // No time on a topic the clock did not see is not "no time spent".
            ms: spent.get(r.id) ?? (timed ? 0 : null),
            skipped: r.status === 'skipped',
        };
    });
    return { topics, headings: [...headings].sort((a, b) => order.get(a) - order.get(b)) };
}

/** A deck's met cards, counted by the day they were first met here; the ones met elsewhere come first, with no day. */
function metCards(s, id) {
    const dayOf = minuteDates();
    const perDay = new Map();
    for (const card of s.cards.all(id)) {
        const day = card.at ? dayOf(card.at.slice(0, 16)) : null;
        perDay.set(day, (perDay.get(day) || 0) + 1);
    }
    return [...perDay].map(([day, n]) => ({ day, n }))
        .sort((a, b) => (a.day === null ? -1 : b.day === null ? 1 : a.day < b.day ? -1 : 1));
}

const clockText = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const minuteOfDay = (ms, timeZone) => {
    const [h, m] = localClock(ms, timeZone).split(':').map(Number);
    return h * 60 + m;
};

/**
 * One day of study by the clock. In minutes when the things done lie close
 * together and nearly all the time was spent between them, else in hours. `start`
 * and `end` are the learner's wall clock; `end` can be `24:00`.
 */
function clockOf({ minutes, hours }, measure, timeZone) {
    const done = minutes.map(r => ({ at: minuteOfDay(Date.parse(`${r.at}:00Z`), timeZone), n: r.n }));
    const spent = hours.map(r => ({ at: minuteOfDay(Date.parse(`${r.hour}:30:00Z`), timeZone), n: r.ms }));

    if (done.length) {
        const first = Math.min(...done.map(d => d.at));
        const length = Math.max(...done.map(d => d.at)) - first + 1;
        const per = MINUTE_STEPS.find(step => Math.ceil(length / step) <= MAX_MINUTE_BARS);
        const bars = per ? Math.ceil(length / per) : 0;
        const time = spent.reduce((sum, r) => sum + r.n, 0);
        if (bars >= MIN_MINUTE_BARS && time <= length * MINUTE_MS * 1.25) {
            const values = Array(bars).fill(0);
            for (const d of done) values[Math.floor((d.at - first) / per)] += d.n;
            return { unit: 'minute', per, start: clockText(first), end: clockText(first + bars * per), values };
        }
    }

    const used = [...done, ...spent].map(r => Math.floor(r.at / 60));
    if (!used.length) return null;
    const first = Math.min(...used);
    const values = Array(Math.max(...used) - first + 1).fill(0);
    if (measure === 'time') for (const r of spent) values[Math.floor(r.at / 60) - first] += r.n;
    // An hour something was done in is never an hour off.
    for (const d of done) {
        const i = Math.floor(d.at / 60) - first;
        values[i] = measure === 'time' ? Math.max(values[i], 1) : values[i] + d.n;
    }
    return { unit: 'hour', per: 1, start: clockText(first * 60), end: clockText((first + values.length) * 60), values };
}

/** Every calendar day from the first to the last, the days off with 0. */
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
        // A day something was done on is never a day off.
        value.set(day, measure === 'time' ? Math.max(value.get(day) || 0, 1) : (value.get(day) || 0) + r.n);
    }
    const out = [];
    for (let ms = Date.parse(`${span.firstDay}T00:00:00Z`); ms <= Date.parse(`${span.lastDay}T00:00:00Z`); ms += DAY_MS) {
        const day = localDate(ms, 'UTC');
        out.push({ day, value: value.get(day) || 0 });
    }
    return out;
}

/** The walk through one course, or null for an unknown project. */
export function completionScene(projectId) {
    const id = Number(projectId);
    const summary = projectCompletion(id);
    if (!summary) return null;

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
        clock: span?.calendarDays === 1 ? clockOf(rows, measure, timeZone) : null,
    };
}
