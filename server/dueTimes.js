// When reviews come due and how many topics each day holds, over every active
// course: what a phone's reminder and widget count from with no connection. And
// what the all-courses review screen (/review) opens with.
//
// The rules are Today's. A review is `reviewDue` (server/decks.js) over active
// courses. New cards are never in it. A card set aside after a report is due in
// the year 9999, so it is past every horizon here. A topic is planned for a day
// when its dates hold that day (`PLANNED_WORK`, server/today.js).
import db from './database.js';
import { reviewDue, SESSION_CARDS } from './decks.js';
import { layTopicDates } from './scheduling.js';
import { studyToday } from './studyDay.js';
import { addDays } from './studyWeek.js';
import { ACTIVE_PROJECT_JOIN, dueReviewCounts, PLANNED_WORK } from './today.js';

/** How far ahead the list looks. */
const AHEAD_DAYS = 60;
/** At most this many moments; a longer list ends at the last one kept. */
const MAX_MOMENTS = 4000;

/**
 * The days the plan is read for. A site answers for a library that sleeps with
 * the last list it had, and past its last day a phone repeats that day's number:
 * with too few days that can be a weekend's, nothing planned and no reminder.
 */
const PLAN_DAYS = 14;

const minuteUp = (ms) => Math.ceil(ms / 60_000) * 60;

// One pass: a card due by the first moment is owed (0), a later one falls in
// the minute it is due by. A minute is rounded up, so a phone never counts a
// card the app does not call due yet.
const momentsSql = `
    SELECT CASE WHEN ${reviewDue('f', '@at')} THEN 0
                ELSE CAST(ceil(unixepoch(f.next_review, 'subsec') / 60.0) AS INTEGER) * 60 END AS moment,
           COUNT(*) AS n
    FROM live_flashcards f
    JOIN live_nodes n ON n.id = f.node_id
    ${ACTIVE_PROJECT_JOIN}
    WHERE ${reviewDue('f', '@until')}
    GROUP BY moment
    ORDER BY moment
    LIMIT ${MAX_MOMENTS + 2}
`;

/**
 * `{ from, days }`: how many topics the plan has for the learner's today, then
 * for each day after it if nothing is studied until then.
 */
function topicsPlanned(now) {
    const from = studyToday({ now: now.getTime() });
    const days = Array(PLAN_DAYS).fill(0);
    const courses = new Map();
    for (const topic of db.prepare(`
        SELECT n.id, n.project_id, n.scheduled_start, n.scheduled_end
        FROM live_nodes n
        ${ACTIVE_PROJECT_JOIN}
        WHERE ${PLANNED_WORK}
    `).all()) {
        if (!courses.has(topic.project_id)) courses.set(topic.project_id, []);
        courses.get(topic.project_id).push(topic);
    }
    for (const [course, topics] of courses) {
        for (let d = 0; d < PLAN_DAYS; d++) {
            const day = addDays(from, d);
            let laid = null;
            // As on Today, a plan that cannot be laid leaves the dates in the rows.
            try { laid = layTopicDates(course, day); } catch { /* said by topicDates.js */ }
            for (const topic of topics) {
                const start = laid ? laid.get(topic.id)?.start : topic.scheduled_start;
                const end = laid ? laid.get(topic.id)?.end : topic.scheduled_end;
                if (start && end && start <= day && end >= day) days[d]++;
            }
        }
    }
    return { from, days };
}

/**
 * `{ v, at, owed, due: [[epoch seconds, count], …], until, topics }`: how many
 * reviews are owed at `at`, the later moments more come due, up to `until`, and
 * the topics planned for the next days.
 */
export function dueTimes({ now = new Date() } = {}) {
    const at = now.toISOString();
    let until = minuteUp(now.getTime() + AHEAD_DAYS * 86_400_000);
    const rows = db.prepare(momentsSql).all({ at, until: new Date(until * 1000).toISOString() });
    let owed = 0;
    const due = [];
    for (const { moment, n } of rows) {
        if (moment === 0) owed = n;
        // A date SQLite cannot read has no moment.
        else if (moment !== null) due.push([moment, n]);
    }
    if (due.length > MAX_MOMENTS) {
        due.length = MAX_MOMENTS;
        until = due[MAX_MOMENTS - 1][0];
    }
    return { v: 1, at, owed, due, until, topics: topicsPlanned(now) };
}

/** How SQLite reads that query, for the check that it uses the due-date index. */
export const dueTimesPlan = () =>
    db.prepare(`EXPLAIN QUERY PLAN ${momentsSql}`).all({ at: '', until: '' }).map((r) => r.detail);

/**
 * What the all-courses review screen shows before a session: how many reviews
 * are owed, the courses they are from, and when the next one comes due.
 */
export function reviewStart() {
    const counts = new Map(dueReviewCounts().map((r) => [r.project_id, r.count]));
    const courses = db.prepare(`
        SELECT id, name, color, icon
        FROM live_projects projects
        WHERE COALESCE(status, 'active') = 'active'
        ORDER BY position ASC, created_at ASC
    `).all().filter((p) => counts.has(p.id)).map((p) => ({ ...p, owed: counts.get(p.id) }));
    // A whole date, not '9999': the column is numeric by affinity, and a bare
    // year would be compared as a number.
    const next = db.prepare(`
        SELECT MIN(f.next_review) AS at
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE f.next_review IS NOT NULL AND NOT (${reviewDue('f')}) AND f.next_review < '9999-01-01'
    `).get().at;
    return { owed: courses.reduce((n, c) => n + c.owed, 0), courses, next: next ?? null };
}

/** Every review owed now over all active courses, longest due first: the session /review opens. */
export function dueReviews() {
    return db.prepare(`
        ${SESSION_CARDS}
        WHERE COALESCE(p.status, 'active') = 'active' AND ${reviewDue('f')}
        ORDER BY f.next_review, f.id
    `).all();
}
