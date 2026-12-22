// When reviews come due, over every active course: what a phone's reminder and
// widget count from with no connection, and what the all-courses review screen
// (/review) opens with.
//
// The rule is Today's: `reviewDue` (server/decks.js) over active courses. New
// cards are never in it. A card set aside after a report is due in the year
// 9999, so it is past every horizon here.
import db from './database.js';
import { reviewDue, SESSION_CARDS } from './decks.js';
import { ACTIVE_PROJECT_JOIN, dueReviewCounts } from './today.js';

/** How far ahead the list looks. */
const AHEAD_DAYS = 60;
/** At most this many moments; a longer list ends at the last one kept. */
const MAX_MOMENTS = 4000;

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
 * `{ v, at, owed, due: [[epoch seconds, count], …], until }`: how many reviews
 * are owed at `at`, and the later moments more come due, up to `until`.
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
    return { v: 1, at, owed, due, until };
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
