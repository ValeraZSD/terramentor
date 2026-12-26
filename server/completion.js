// server/completion.js — the record of a finished project.
//
// Finished uses the same rule as the progress ring (server/progress.js), evaluated
// exactly: a deck one card short is never finished, even if it rounds to 100%.
//
// Nothing is estimated. Time spent is the study clock's record
// (server/studyTime.js), which only exists from the day the clock started, so an
// older course has a PARTIAL total.
//
// Counting rules shared with `buildTodayActivity` (server/today.js):
//   • Only work done in this app: `review_log.source = 'app'`.
//   • `flashcard` evidence rows are batched ratings (server/cardEvidence.js) of
//   reviews already counted.
//   • Reviews are rows, cards seen are distinct card ids.
//
// Only PERMANENT records. Not `feed_items`: a rewritten part replaces the row, and
// the startup sweep in `server/database.js` takes a closed node's questions, so
// totals would shrink. The series comes from `review_log`, `mastery_evidence` and
// `nodes.completed_at`; `study_time` adds days with clock time and nothing done.
//
// A day is the learner's calendar day (server/studyDay.js). Rows come out of SQL per
// UTC minute (per hour for the clock) and are folded into days here, since no SQL
// offset is right across a clock change.

import db from './database.js';
import { WORK_LEAF } from './today.js';
import { estimateProven } from './mastery.js';
import { projectProgress, topicFraction } from './progress.js';
import { daysBetween } from './scheduling.js';
import { learnerTimeZone, minuteDates } from './studyDay.js';
import { hourDate, projectStudyTime } from './studyTime.js';
import { readSetting } from './statements.js';

/** Which projects have already had their summary shown and dismissed. */
const CELEBRATED_SETTING = 'celebrated_projects';
/** Which of them were opened up again after that: their next ending is not the first. */
const REOPENED_SETTING = 'reopened_projects';

/** Rows of ids, all written or none: one statement. */
function writeIds(rows) {
    try {
        db.prepare(`INSERT INTO settings (key, value) VALUES ${rows.map(() => '(?, ?)').join(', ')} ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
            .run(...rows.flatMap(([key, ids]) => [key, JSON.stringify([...ids])]));
    } catch { /* a locked database must not break a dismissal */ }
}

function readIds(key) {
    try {
        const raw = JSON.parse(readSetting(key) || '[]');
        return new Set(Array.isArray(raw) ? raw.map(Number).filter(Number.isInteger) : []);
    } catch {
        return new Set();
    }
}

/** Ids whose summary has been seen. One settings row, not one per project. */
export const celebratedProjects = () => readIds(CELEBRATED_SETTING);

/** Only an ending can have been seen: a mark on an open course would make its first ending a repeat. */
export function markCelebrated(projectId) {
    if (!projectCompletion(projectId)?.complete) return;
    const ids = celebratedProjects();
    ids.add(Number(projectId));
    writeIds([[CELEBRATED_SETTING, ids]]);
}

/**
 * Forget that a project's summary was shown.
 *
 * Called when a finished project stops being finished (a topic reopened or added),
 * so finishing it again shows the screen again.
 */
export function clearCelebrated(projectId) {
    const ids = celebratedProjects();
    if (!ids.delete(Number(projectId))) return;
    writeIds([[CELEBRATED_SETTING, ids], [REOPENED_SETTING, readIds(REOPENED_SETTING).add(Number(projectId))]]);
}

/**
 * Bucket sizes in days, widest last; the first that fits the span into `MAX_BUCKETS`
 * wins.
 * Uniform day counts, not calendar weeks/months, which are ragged at both ends.
 */
export const BUCKET_SIZES = [1, 2, 3, 7, 14, 30, 60, 90, 180, 365];

/** Above this the bars stop being readable in the ~330px a phone gives them. */
export const MAX_BUCKETS = 30;

/** Below this there is no shape to see, and a sentence says it better. */
export const MIN_BUCKETS = 3;

export function bucketSizeFor(spanDays) {
    for (const size of BUCKET_SIZES) {
        if (Math.ceil(spanDays / size) <= MAX_BUCKETS) return size;
    }
    return BUCKET_SIZES[BUCKET_SIZES.length - 1];
}

const DAY_MS = 86_400_000;
const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (s) => Date.parse(`${s}T00:00:00Z`);

/**
 * Turn `[{ day, n }]` into a fixed number of equal buckets spanning first→last.
 *
 * Pure, so `tools/completion-gates.mjs` asserts bar count and totals for spans from
 * one day to ten years.
 */
export function bucketActivity(days) {
    const rows = (days || []).filter(d => d && d.day).sort((a, b) => (a.day < b.day ? -1 : 1));
    if (!rows.length) return null;
    const first = rows[0].day;
    const last = rows[rows.length - 1].day;
    const spanDays = daysBetween(first, last) + 1;
    const size = bucketSizeFor(spanDays);
    const count = Math.max(1, Math.ceil(spanDays / size));
    if (count < MIN_BUCKETS) return null;

    const buckets = Array.from({ length: count }, (_, i) => ({
        start: dayStr(dayMs(first) + i * size * DAY_MS),
        count: 0,
    }));
    for (const row of rows) {
        const index = Math.min(count - 1, Math.floor(daysBetween(first, row.day) / size));
        buckets[index].count += Number(row.n) || 0;
    }
    return { days: size, buckets };
}

/**
 * Days studied, the longest unbroken run, and the busiest day.
 * Unbroken means calendar days: `study_days` is a plan, not a record.
 */
export function activitySpan(days) {
    const rows = (days || []).filter(d => d && d.day).sort((a, b) => (a.day < b.day ? -1 : 1));
    if (!rows.length) return null;
    let longestStreak = 0;
    let run = 0;
    let previous = null;
    let best = rows[0];
    for (const row of rows) {
        run = previous && daysBetween(previous, row.day) === 1 ? run + 1 : 1;
        if (run > longestStreak) longestStreak = run;
        previous = row.day;
        if ((Number(row.n) || 0) > (Number(best.n) || 0)) best = row;
    }
    const first = rows[0].day;
    const last = rows[rows.length - 1].day;
    return {
        firstDay: first,
        lastDay: last,
        calendarDays: daysBetween(first, last) + 1,
        studyDays: rows.length,
        longestStreak,
        bestDay: { date: best.day, count: Number(best.n) || 0 },
    };
}

// Work leaves with their card counts: the same set and columns `server/progress.js`
// rolls up, so "finished" and "100%" are one decision.
const WORK_LEAF_ROWS = `
    SELECT n.id AS id, n.status AS status,
           COUNT(f.id) AS cards,
           SUM(CASE WHEN f.review_count > 0 AND f.last_reviewed IS NOT NULL THEN 1 ELSE 0 END) AS seen
    FROM live_nodes n
    LEFT JOIN live_flashcards f ON f.node_id = n.id
    WHERE n.project_id = ? AND ${WORK_LEAF}
    GROUP BY n.id
`;

const PROJECT_CARDS = `
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN f.review_count > 0 AND f.last_reviewed IS NOT NULL THEN 1 ELSE 0 END) AS met
    FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
    WHERE n.project_id = ?
`;

// Everything the learner DID, one row per UTC minute that holds any of it.
// Three sources, unioned: they share only a timestamp, and a join would
// multiply them. strftime() reads both stored shapes (`…T…Z` and SQLite's own).
const MINUTE = (col) => `strftime('%Y-%m-%dT%H:%M', ${col})`;
const ACTIVITY_MINUTES = `
    SELECT at, SUM(n) AS n FROM (
        SELECT ${MINUTE('rl.reviewed_at')} AS at, COUNT(*) AS n
        FROM review_log rl
        JOIN live_flashcards f ON f.id = rl.card_id
        JOIN live_nodes nd ON nd.id = f.node_id
        WHERE nd.project_id = ? AND rl.source = 'app'
        GROUP BY at
      UNION ALL
        SELECT ${MINUTE('me.created_at')} AS at, COUNT(*) AS n
        FROM mastery_evidence me
        JOIN live_nodes nd ON nd.id = me.node_id
        WHERE nd.project_id = ? AND me.evidence_type != 'flashcard'
        GROUP BY at
      UNION ALL
        SELECT ${MINUTE('nd.completed_at')} AS at, COUNT(*) AS n
        FROM live_nodes nd
        WHERE nd.project_id = ? AND nd.completed_at IS NOT NULL AND nd.is_note = 0
        GROUP BY at
    )
    WHERE at IS NOT NULL
    GROUP BY at
`;

/** What was done and studied on a project, as stored: per UTC minute and per UTC hour. */
export function activityRows(projectId) {
    const id = Number(projectId);
    const s = statements();
    return { minutes: s.activity.all(id, id, id), hours: s.timeHours.all(id) };
}

/**
 * Everything done on the project: one `{ day, n }` per learner's day, oldest
 * first; the study clock's ms per day; and `firstUtcDate`, the UTC date of the
 * first thing done.
 * A day the clock counted time on is a day studied even with nothing done: it
 * adds a day and no things done.
 */
function activityDays(id) {
    const { minutes, hours } = activityRows(id);
    const timeZone = learnerTimeZone();
    const dayOf = minuteDates(timeZone);
    const counts = new Map();
    let firstUtcDate = null;
    for (const r of minutes) {
        const day = dayOf(r.at);
        counts.set(day, (counts.get(day) || 0) + r.n);
        const utc = r.at.slice(0, 10);
        if (!firstUtcDate || utc < firstUtcDate) firstUtcDate = utc;
    }
    const time = new Map();
    for (const r of hours) {
        const day = hourDate(r.hour, timeZone);
        time.set(day, (time.get(day) || 0) + r.ms);
        if (!counts.has(day)) counts.set(day, 0);
    }
    const days = [...counts].map(([day, n]) => ({ day, n })).sort((a, b) => (a.day < b.day ? -1 : 1));
    return { days, time, firstUtcDate };
}

let stmts = null;
function statements() {
    if (stmts) return stmts;
    stmts = {
        project: db.prepare('SELECT id, name, icon, color, status, start_date, deadline, created_at FROM live_projects projects WHERE id = ?'),
        leaves: db.prepare(WORK_LEAF_ROWS),
        cards: db.prepare(PROJECT_CARDS),
        activity: db.prepare(ACTIVITY_MINUTES),
        timeHours: db.prepare(`
            SELECT st.hour AS hour, SUM(st.active_ms) AS ms
            FROM study_time st JOIN live_nodes nd ON nd.id = st.node_id
            WHERE nd.project_id = ?
            GROUP BY st.hour
        `),
        reviews: db.prepare(`
            SELECT COUNT(*) AS reviews, COUNT(DISTINCT rl.card_id) AS cardsSeen
            FROM review_log rl
            JOIN live_flashcards f ON f.id = rl.card_id
            JOIN live_nodes n ON n.id = f.node_id
            WHERE n.project_id = ? AND rl.source = 'app'
        `),
        answers: db.prepare(`
            SELECT COALESCE(SUM(me.total), 0) AS answers, COALESCE(SUM(me.score), 0) AS correct,
                   COUNT(*) AS sittings
            FROM mastery_evidence me
            JOIN live_nodes n ON n.id = me.node_id
            WHERE n.project_id = ? AND me.evidence_type != 'flashcard'
        `),
        quizzes: db.prepare(`
            SELECT COUNT(*) AS quizzes FROM quiz_attempts qa
            JOIN live_quizzes q ON q.id = qa.quiz_id
            JOIN live_nodes n ON n.id = q.node_id
            WHERE n.project_id = ?
        `),
        papers: db.prepare(`
            SELECT COUNT(*) AS papers FROM paper_attempts pa
            JOIN live_nodes n ON n.id = pa.node_id
            WHERE n.project_id = ?
        `),
        mastery: db.prepare(`
            SELECT COUNT(*) AS tracked,
                   AVG(m.mastery_score) AS average
            FROM node_mastery m
            JOIN live_nodes n ON n.id = m.node_id
            WHERE n.project_id = ? AND ${WORK_LEAF}
        `),
        // Over the line on the stored estimate; `estimateProven` then takes
        // card reviews and drills out, which never prove a topic.
        provenCandidates: db.prepare(`
            SELECT m.node_id FROM node_mastery m
            JOIN live_nodes n ON n.id = m.node_id
            WHERE n.project_id = ? AND ${WORK_LEAF}
              AND m.mastery_score >= ? AND m.total_attempts > 0
        `),
    };
    return stmts;
}

/** A count that may legitimately be absent reads as 0, never as null. */
const n = (value) => Number(value) || 0;

/**
 * `server/progress.js`'s rule, per row: a topic is done when closed or all its
 * cards are met; a project with no topics, when all cards are met. Never compare
 * the rolled-up fraction to 1: it rounds away the last card.
 */
function isFinished(leaves, cards) {
    if (leaves.length) return leaves.every(row => topicFraction(row) >= 1);
    return cards.total > 0 && cards.met >= cards.total;
}

/** A project that came into the library already finished: its screen is for the day that happens here, so it counts as shown. */
export function arrivedFinished(projectId) {
    if (projectCompletion(projectId)?.complete) markCelebrated(projectId);
}

/**
 * Everything the finished-project screen draws, for one project.
 *
 * Always a payload, finished or not (null only for an unknown project); `complete`
 * alone decides whether anything is shown.
 */
export function projectCompletion(projectId) {
    const id = Number(projectId);
    const s = statements();
    const project = s.project.get(id);
    if (!project) return null;

    const leaves = s.leaves.all(id);
    const cardRow = s.cards.get(id) || {};
    const cards = { total: n(cardRow.total), met: n(cardRow.met) };

    const topics = {
        total: leaves.length,
        completed: leaves.filter(r => r.status === 'completed').length,
        skipped: leaves.filter(r => r.status === 'skipped').length,
    };

    const finished = isFinished(leaves, cards);
    // Skipping every topic reaches 100% but is no achievement: the screen never
    // opens itself for it (the menu entry still reaches the summary).
    const didSomething = topics.completed > 0 || cards.met > 0;
    const complete = finished && didSomething;

    const celebrated = celebratedProjects().has(id);
    // Reopened since: clear it here, on the read, rather than hook every edit.
    if (!complete && celebrated) clearCelebrated(id);

    const { days: activity, time: timeByDay, firstUtcDate } = activityDays(id);
    const span = activitySpan(activity);
    const reviews = s.reviews.get(id) || {};
    const answers = s.answers.get(id) || {};
    const threshold = parseFloat(readSetting('mastery_threshold') || '0.85') || 0.85;
    const mastery = s.mastery.get(id) || {};
    const proven = s.provenCandidates.all(id, threshold).filter(r => estimateProven(r.node_id, threshold)).length;

    const answered = n(answers.answers);
    const correct = n(answers.correct);
    const studied = projectStudyTime(id);
    const hasTime = !!studied && studied.totalMs > 0;
    // Something was done before the clock started, so the time is real but
    // partial. Compared in UTC dates, since the clock's start is a UTC date, not
    // the learner's day.
    const partial = hasTime && !!studied.countedSince
        && !!firstUtcDate && firstUtcDate < studied.countedSince;
    // Time per day when the clock saw all of it, else things done (earlier
    // weeks would show empty). Every day of the span is in the rows, so both
    // share one axis.
    const timeline = (() => {
        if (hasTime && !partial) {
            const shape = bucketActivity(activity.map(d => ({ day: d.day, n: timeByDay.get(d.day) || 0 })));
            return shape && { ...shape, measure: 'time' };
        }
        const shape = bucketActivity(activity);
        return shape && { ...shape, measure: 'count' };
    })();

    return {
        complete,
        celebrated: complete && celebrated,
        // Its ending was shown before and the course was opened up since.
        again: readIds(REOPENED_SETTING).has(id),
        project: {
            id: project.id,
            name: project.name,
            icon: project.icon,
            color: project.color,
            status: project.status || 'active',
            deadline: project.deadline || null,
            startDate: project.start_date || null,
        },
        work: {
            fraction: projectProgress(id).fraction,
            topics,
            cards,
        },
        effort: {
            reviews: n(reviews.reviews),
            cardsSeen: n(reviews.cardsSeen),
            answers: answered,
            correct,
            // Null, not 0: "none answered" is not "all wrong".
            accuracy: answered > 0 ? correct / answered : null,
            sittings: n(answers.sittings),
            quizzes: n(s.quizzes.get(id)?.quizzes),
            papers: n(s.papers.get(id)?.papers),
        },
        mastery: {
            tracked: n(mastery.tracked),
            proven,
            average: mastery.tracked ? Number(mastery.average) : null,
            threshold,
        },
        span,
        // Against the plan, positive = early, measured to the last day of activity,
        // not to today.
        schedule: project.deadline && span
            ? { deadline: project.deadline, daysEarly: daysBetween(span.lastDay, project.deadline) }
            : null,
        timeline,
        // Null, not zero, when the clock never ran on it: no tile.
        time: hasTime
            ? {
                totalMs: studied.totalMs,
                studyDays: studied.studyDays,
                bestDay: studied.bestDay,
                since: studied.countedSince,
                partial,
            }
            : null,
    };
}
