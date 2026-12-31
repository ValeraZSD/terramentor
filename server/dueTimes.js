// When reviews come due and how many topics each day holds, over every active
// course: what a phone's reminder and widget count from with no connection. And
// what the all-courses review screen (/review) opens with.
//
// The rules are Today's. A review is `reviewDue` (server/decks.js) over active
// courses. The list for a phone holds every review by its own date, and beside it
// the most each day asks for (`mostAsked`, server/catchUp.js): none on a day off,
// the day's share while catching up. New cards are never in it. A card set aside after a report is due in
// the year 9999, so it is past every horizon here. A topic is planned for a day
// when its dates hold that day (`PLANNED_WORK`, server/today.js).
import db from './database.js';
import { askableSql } from './cardFiles.js';
import { mostAsked, offFrom, reviewGate } from './catchUp.js';
import { HORIZON } from './daysOffModel.js';
import { reviewDue, SESSION_CARDS } from './decks.js';
import { layTopicDates } from './scheduling.js';
import { dayBounds, localDate, studyToday } from './studyDay.js';
import { addDays, daysBetween } from './studyWeek.js';
import { ACTIVE_PROJECT_JOIN, dueReviewCounts, PLANNED_WORK } from './today.js';

/** How far ahead the list looks. */
const AHEAD_DAYS = 60;
/** At most this many moments; a longer list ends at the last one kept. */
const MAX_MOMENTS = 4000;

/**
 * The days the plan is read for. A site may answer with the last list it had,
 * and past its last day a phone repeats that day's number:
 * with too few days that can be a weekend's, nothing planned and no reminder.
 */
const PLAN_DAYS = 14;

const minuteUp = (ms) => Math.ceil(ms / 60_000) * 60;

// One pass: a card due by the first moment is owed (0), a later one falls in
// the minute it is due by. A minute is rounded up, so a phone never counts a
// card the app does not call due yet.
const momentsSql = `
    SELECT CASE WHEN f.next_review <= @at THEN 0
                ELSE CAST(ceil(unixepoch(f.next_review, 'subsec') / 60.0) AS INTEGER) * 60 END AS moment,
           COUNT(*) AS n
    FROM live_flashcards f
    JOIN live_nodes n ON n.id = f.node_id
    ${ACTIVE_PROJECT_JOIN}
    WHERE f.next_review <= @until
    GROUP BY moment
    ORDER BY moment
    LIMIT ${MAX_MOMENTS + 2}
`;

/**
 * `{ from, days, reviews }`: how many topics the plan has for the learner's
 * today, then for each day after it if nothing is studied until then; and the
 * most reviews each of them asks for, -1 where nothing holds any back.
 */
function topicsPlanned(now) {
    const from = studyToday({ now: now.getTime() });
    const days = Array(PLAN_DAYS).fill(0);
    const asked = mostAsked(PLAN_DAYS, { now });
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
            // On a day off Today shows no plan.
            if (asked[d].off) continue;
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
    return { from, days, reviews: asked.map(({ most }) => most ?? -1) };
}

/**
 * `{ v, at, owed, due: [[epoch seconds, count], …], until, topics }`: how many
 * reviews are due by `at`, the later moments more come due, up to `until`, and
 * the topics planned for the next days with the most reviews each day asks for.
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
 * When there is more to review than now: the next review's own date, or the
 * start of the first day that asks for it. Null when none is ahead.
 */
function nextAsked(owed, now) {
    const { day, off, cut } = reviewGate({ now });
    const isOff = offFrom(day.date);
    const at = now.toISOString();
    // A whole date, not '9999': the column is numeric by affinity, and a bare
    // year would be compared as a number.
    const { waiting, next } = db.prepare(`
        SELECT COUNT(*) FILTER (WHERE f.next_review <= @at) AS waiting, MIN(f.next_review) FILTER (WHERE f.next_review > @at) AS next
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE f.next_review < '9999-01-01' AND ${askableSql('f')}
    `).get({ at });
    const held = waiting > owed;
    if (!held && !next) return null;
    let k = held ? 1 : Math.max(off || cut ? 1 : 0, daysBetween(day.date, localDate(Date.parse(next), day.timeZone)));
    while (isOff(k) && k < HORIZON) k++;
    const start = k > 0 ? dayBounds(addDays(day.date, k), day.timeZone).start : at;
    return !held && next > start ? next : start;
}

/**
 * What the all-courses review screen shows before a session: how many reviews
 * are owed, the courses they are from, and when the next one comes due.
 */
export function reviewStart({ now = new Date() } = {}) {
    const counts = new Map(dueReviewCounts().map((r) => [r.project_id, r.count]));
    const courses = db.prepare(`
        SELECT id, name, color, icon
        FROM live_projects projects
        WHERE COALESCE(status, 'active') = 'active'
        ORDER BY position ASC, created_at ASC
    `).all().filter((p) => counts.has(p.id)).map((p) => ({ ...p, owed: counts.get(p.id) }));
    const owed = courses.reduce((n, c) => n + c.owed, 0);
    return { owed, courses, next: nextAsked(owed, now) };
}

/** Every review owed now over all active courses, longest due first: the session /review opens. */
export function dueReviews() {
    return db.prepare(`
        ${SESSION_CARDS}
        WHERE COALESCE(p.status, 'active') = 'active' AND ${reviewDue('f')}
        ORDER BY f.next_review, f.id
    `).all();
}
