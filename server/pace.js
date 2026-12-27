// server/pace.js — the learner's record read out of the library, for the pace
// verdict in server/paceModel.js. The model is pure; this file supplies the
// facts and reads the clock (once, as `now`, which callers may pass).
//
// What counts as work closed:
//   topics — a WORK_LEAF set completed, at its `completed_at`. Notes, sections,
//   a deck's stages and a completion with no time do not count. A skipped topic
//   is closed but not studied, so not pace.
//   cards — a card's FIRST review, unless within 2 seconds of the review before
//   or after it (closer rows are a script or test, not a person). A first in-app
//   row with `state_before` > 0 (imported with a review count but no history)
//   was met before the log existed, so it does not count. A row with no
//   `state_before` is unknown, so it counts; decks.js and feed.js use the
//   stricter `= 0` because they pick today's new cards.
//
// Each unit's record begins on its own day: topics at the oldest course with a
// topic (or an older completion), cards at the oldest card (or an older review).
// The card record reads the cards that still exist, so deleting a deck's oldest
// cards moves it forward.
//
// Days are the learner's (server/studyDay.js): a topic closed late Monday UTC
// may belong to Tuesday's week.

import db from './database.js';
import { WORK_LEAF, OPEN_WORK_LEAF } from './today.js';
import { projectCountsInCards } from './progress.js';
import { probeAvailability } from './placement.js';
import { dayBounds, learnerTimeZone, localDate, mondayOf, studyToday } from './studyDay.js';
import { OFFERS, RANGE_FROM_WEEKS, STRIP_BANDS, judgeDate, learnerPace, weeklyTarget } from './paceModel.js';
import { courseTime } from './courseTime.js';
import { readStudyDays } from './studyWeek.js';
import { daysOffRanges } from './daysOff.js';

const BURST_SECONDS = 2;
// julianday() carries about a tenth of a millisecond of float error: two rows
// written exactly 2.000 s apart read as 1.99999 s. A millisecond of slack keeps
// them apart without letting a real burst through.
const BURST_SLACK = 0.001;
const MISSES = new Set(['under_pace', 'tight', 'out_of_reach']);
const AS_ISO =(col) => `strftime('%Y-%m-%dT%H:%M:%SZ', ${col})`;

// Every card's first review, with its neighbours in the whole log; CARD_MET
// keeps the ones a person made (see the header).
const FIRST_REVIEWS = `
    WITH r AS (
        SELECT rl.card_id, rl.reviewed_at, rl.source, rl.state_before, julianday(rl.reviewed_at) AS jd,
               LAG(julianday(rl.reviewed_at)) OVER w AS prev_jd,
               LEAD(julianday(rl.reviewed_at)) OVER w AS next_jd,
               ROW_NUMBER() OVER (PARTITION BY rl.card_id ORDER BY julianday(rl.reviewed_at), rl.id) AS nth
        FROM review_log rl
        WINDOW w AS (ORDER BY julianday(rl.reviewed_at), rl.id)
    )`;
const CARD_MET = `r.nth = 1
    AND (r.source <> 'app' OR COALESCE(r.state_before, 0) = 0)
    AND (r.prev_jd IS NULL OR (r.jd - r.prev_jd) * 86400 >= ${BURST_SECONDS - BURST_SLACK})
    AND (r.next_jd IS NULL OR (r.next_jd - r.jd) * 86400 >= ${BURST_SECONDS - BURST_SLACK})`;

let stmts = null;
// Prepared on first use: today.js and this file sit in an import cycle with
// scheduling.js, and WORK_LEAF is not readable while that cycle is resolving.
function statements() {
    if (stmts) return stmts;
    stmts = {
        topicsClosed: db.prepare(`
            SELECT ${AS_ISO('n.completed_at')} AS at FROM live_nodes n
            WHERE n.status = 'completed' AND n.completed_at IS NOT NULL AND ${WORK_LEAF}
        `),
        cardsMet: db.prepare(`${FIRST_REVIEWS} SELECT ${AS_ISO('r.reviewed_at')} AS at FROM r WHERE ${CARD_MET}`),
        // One course's share of the same, between two instants: the plan
        // panel's "this week" line.
        topicsClosedIn: db.prepare(`
            SELECT COUNT(*) AS c FROM live_nodes n
            WHERE n.project_id = ? AND n.status = 'completed' AND n.completed_at IS NOT NULL AND ${WORK_LEAF}
              AND julianday(n.completed_at) >= julianday(?) AND julianday(n.completed_at) < julianday(?)
        `),
        cardsMetIn: db.prepare(`${FIRST_REVIEWS}
            SELECT COUNT(*) AS c FROM r
            JOIN live_flashcards f ON f.id = r.card_id JOIN live_nodes n ON n.id = f.node_id
            WHERE ${CARD_MET} AND n.project_id = ? AND r.jd >= julianday(?) AND r.jd < julianday(?)
        `),
        // Where each unit's record begins: single aggregates, so a screen
        // needing only topics never pays for the review log's window query.
        firstTopicCourse: db.prepare(`
            SELECT MIN(${AS_ISO('p.created_at')}) AS at FROM live_projects p
            WHERE EXISTS (SELECT 1 FROM live_nodes n WHERE n.project_id = p.id AND ${WORK_LEAF})
        `),
        firstCard: db.prepare(`SELECT ${AS_ISO('MIN(julianday(created_at))')} AS at FROM live_flashcards flashcards`),
        firstClosed: db.prepare(`
            SELECT ${AS_ISO('MIN(julianday(n.completed_at))')} AS at FROM live_nodes n
            WHERE n.status = 'completed' AND n.completed_at IS NOT NULL AND ${WORK_LEAF}
        `),
        firstReview: db.prepare(`SELECT ${AS_ISO('MIN(julianday(reviewed_at))')} AS at FROM review_log`),
        project: db.prepare('SELECT id, deadline, deadline_fixed, status FROM live_projects projects WHERE id = ?'),
        // The study week the learner last chose, by the newest dated course.
        lastWeek: db.prepare(`
            SELECT study_days FROM live_projects projects
            WHERE start_date IS NOT NULL AND deadline IS NOT NULL ORDER BY id DESC LIMIT 1
        `),
        projectStart: db.prepare('SELECT start_date FROM live_projects projects WHERE id = ?'),
        // When each unit of one course was done: its closed topics, and its
        // cards met by CARD_MET's rule (the "this week" line's), among the
        // cards unmetCards counts as met. A card met in a burst or imported
        // with its history has no day here and joins the starting amount.
        courseTopicsClosed: db.prepare(`
            SELECT ${AS_ISO('n.completed_at')} AS at FROM live_nodes n
            WHERE n.project_id = ? AND n.status = 'completed' AND n.completed_at IS NOT NULL AND ${WORK_LEAF}
        `),
        courseCardsMet: db.prepare(`${FIRST_REVIEWS}
            SELECT ${AS_ISO('r.reviewed_at')} AS at FROM r
            JOIN live_flashcards f ON f.id = r.card_id JOIN live_nodes n ON n.id = f.node_id
            WHERE ${CARD_MET} AND n.project_id = ? AND COALESCE(f.review_count, 0) > 0 AND f.last_reviewed IS NOT NULL
        `),
        openTopics: db.prepare(`SELECT COUNT(*) AS c FROM live_nodes n WHERE n.project_id = ? AND ${OPEN_WORK_LEAF}`),
        // Every unit of the course, open or not: the plan strip's "N of M".
        allTopics: db.prepare(`SELECT COUNT(*) AS c FROM live_nodes n WHERE n.project_id = ? AND ${WORK_LEAF}`),
        allCards: db.prepare('SELECT COUNT(*) AS c FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ?'),
        unmetCards: db.prepare(`
            SELECT COUNT(*) AS c FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
            WHERE n.project_id = ? AND NOT (COALESCE(f.review_count, 0) > 0 AND f.last_reviewed IS NOT NULL)
        `),
        // Other courses still asking for time: active, not paused, dated today or later
        // (the deadline day is still a study day), with a topic or a card left.
        otherCourses: db.prepare(`
            SELECT COUNT(*) AS c FROM live_projects p
            WHERE p.id != ? AND COALESCE(p.status, 'active') = 'active' AND COALESCE(p.paused, 0) = 0
              AND p.deadline IS NOT NULL AND p.deadline >= ?
              AND (EXISTS (SELECT 1 FROM live_nodes n WHERE n.project_id = p.id AND ${OPEN_WORK_LEAF})
                   OR EXISTS (SELECT 1 FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
                              WHERE n.project_id = p.id AND NOT (COALESCE(f.review_count, 0) > 0 AND f.last_reviewed IS NOT NULL)))
        `),
    };
    return stmts;
}

const toDays = (rows, timeZone) => rows
    .map(r => Date.parse(r.at))
    .filter(Number.isFinite)
    .map(ms => localDate(ms, timeZone));

/**
 * The day the learner's record in one unit begins. Topics: the oldest course
 * with a topic, or an older completion brought in with an imported course.
 * Cards: the oldest card, or an older review brought in with its history.
 */
export function recordSince(unit, { timeZone = learnerTimeZone() } = {}) {
    const s = statements();
    const sources = unit === 'cards'
        ? [s.firstCard.get()?.at, s.firstReview.get()?.at]
        : [s.firstTopicCourse.get()?.at, s.firstClosed.get()?.at];
    const days = sources
        .map(at => Date.parse(at))
        .filter(Number.isFinite)
        .map(ms => localDate(ms, timeZone));
    return days.length ? days.reduce((a, b) => (b < a ? b : a)) : null;
}

/** The learner's record as local days: when topics were closed, when cards were first met. */
export function learnerRecord({ timeZone = learnerTimeZone() } = {}) {
    const s = statements();
    return {
        topicsSince: recordSince('topics', { timeZone }),
        cardsSince: recordSince('cards', { timeZone }),
        topicDays: toDays(s.topicsClosed.all(), timeZone),
        cardDays: toDays(s.cardsMet.all(), timeZone),
    };
}

let partial = false;
/** This library is only a part of the learner's (downloaded courses, src/offline/engine): their pace cannot be told from it. */
export function recordIsPartial() { partial = true; }

/**
 * The learner's weeks in both units, shared by every course a screen judges.
 * Each unit is read on first use and kept: a screen with no dated deck never
 * runs the review log's window query, and one with no date reads nothing.
 */
export function libraryPace({ now = Date.now(), timeZone = learnerTimeZone() } = {}) {
    const today = studyToday({ now, timeZone });
    const s = statements();
    const daysOff = daysOffRanges();
    let topics, cards;
    if (partial) topics = cards = learnerPace([], { since: null, today });
    return {
        today,
        daysOff,
        get topics() {
            return topics ??= learnerPace(toDays(s.topicsClosed.all(), timeZone), { since: recordSince('topics', { timeZone }), today, daysOff });
        },
        get cards() {
            return cards ??= learnerPace(toDays(s.cardsMet.all(), timeZone), { since: recordSince('cards', { timeZone }), today, daysOff });
        },
    };
}

/**
 * What a new course is sized with when it has a date: the study week of the
 * learner's newest dated course (Monday to Friday before one), and their best
 * run of topics a week once there is a month of record, else null.
 * `from`: the first day of a course that is continued. Its time was counted from
 * there, so the days off since then are left out of it again.
 *
 * @returns {{ today: string, studyDays: number[], perWeek: number|null, daysOff: { first: string, last: string }[] }}
 */
export function newCoursePace({ from = null, ...opts } = {}) {
    const { today, topics } = libraryPace(opts);
    return {
        today,
        studyDays: readStudyDays(statements().lastWeek.get()?.study_days),
        perWeek: topics.weeksOfData >= RANGE_FROM_WEEKS && topics.best > 0 ? topics.best : null,
        daysOff: daysOffRanges().filter(r => r.last >= (from ?? today)),
    };
}

/** The time a course made today has until `deadline` (courseTime.js), or null without one. */
export function newCourseTime(deadline) {
    if (!deadline) return null;
    const { today, ...pace } = newCoursePace();
    return courseTime({ from: today, deadline, ...pace });
}

/**
 * Who may change a course's date: the learner's "exam date, cannot move" mark
 * (`deadline_fixed`). A date a teacher set (`assigned`) has no column yet, so
 * every date in a library is the learner's own. The one place that reads both.
 */
function dateOwnership(project) {
    return { fixed: Boolean(project.deadline_fixed), assigned: false };
}

/**
 * The verdict on one course's date, or null when it has none.
 *
 * @param {number|string} projectId
 * @param {{ now?: number, timeZone?: string, library?: ReturnType<typeof libraryPace> }} [opts]
 *   `library` lets a screen judging many courses read the record once.
 *   `offers: false` skips the placement probe behind the "check what you
 *   know" offer, for a reader that uses only the band (the feed).
 *   `daysOff`: the days off to judge it with, for a preview of new ones.
 */
export function projectVerdict(projectId, { now = Date.now(), timeZone = learnerTimeZone(), library = null, offers = true, daysOff = null } = {}) {
    const s = statements();
    const project = s.project.get(projectId);
    if (!project?.deadline) return null;
    const lib = library || libraryPace({ now, timeZone });
    const cards = projectCountsInCards(project.id);
    const open = cards ? s.unmetCards.get(project.id).c : s.openTopics.get(project.id).c;
    const otherCourses = s.otherCourses.get(project.id, lib.today).c;
    const verdict = judgeDate(cards ? lib.cards : lib.topics, {
        open,
        deadline: project.deadline,
        today: lib.today,
        unit: cards ? 'cards' : 'topics',
        daysOff: daysOff ?? lib.daysOff ?? daysOffRanges(),
        otherCourses,
        ...dateOwnership(project),
    });
    // Offered only when the date misses, since probing walks the course's tree;
    // decks have no topics to place. Slotted in by OFFERS' order rather than
    // re-judging, which would re-run both finish-range simulations.
    if (offers && !cards && MISSES.has(verdict.band) && probeAvailability(project.id).available === true) {
        verdict.offers = [...verdict.offers, { kind: 'check_known' }]
            .sort((a, b) => OFFERS.indexOf(a.kind) - OFFERS.indexOf(b.kind));
    }
    return { ...verdict, otherCourses };
}

/**
 * One course's work closed this week so far, Monday (the study-day picker's
 * week) to today on the learner's calendar, in the verdict's unit, and the
 * week's target (`weeklyTarget`): the "this week" line under the plan's strip.
 * The course's own, not the library's: a week spent on another course is no
 * progress on this one. Null where the strip is not drawn.
 *
 * @param {{ band: string, unit: string, open: number, deadline: string|null }} verdict
 * @param {{ today?: string, now?: number, timeZone?: string }} [opts] `today`:
 *   the day the verdict was judged on (`libraryPace().today`), so the count and
 *   the verdict's open work are read for the same day, even across midnight.
 * @returns {{ since: string, count: number, target: number|null } | null}
 */
export function weekSoFar(projectId, verdict, { today = null, now = Date.now(), timeZone = learnerTimeZone() } = {}) {
    if (!verdict || !STRIP_BANDS.includes(verdict.band)) return null;
    const s = statements();
    today ??= studyToday({ now, timeZone });
    const since = mondayOf(today);
    const from = dayBounds(since, timeZone).start;
    const to = dayBounds(today, timeZone).end;
    const row = verdict.unit === 'cards' ? s.cardsMetIn.get(projectId, from, to) : s.topicsClosedIn.get(projectId, from, to);
    const target = weeklyTarget({ open: verdict.open, doneThisWeek: row.c, deadline: verdict.deadline, weekStart: since, daysOff: daysOffRanges() });
    return { since, count: row.c, target };
}

/**
 * The course's work so far in the verdict's unit: what is done and how much
 * there is, for the plan strip's fill and its "N of M" label. Done is the whole
 * minus the verdict's open count, so the two never disagree. Null where the
 * strip is not drawn.
 *
 * @param {{ band: string, unit: string, open: number }} verdict
 * @returns {{ done: number, total: number } | null}
 */
export function workSoFar(projectId, verdict) {
    if (!verdict || !STRIP_BANDS.includes(verdict.band)) return null;
    const s = statements();
    const total = (verdict.unit === 'cards' ? s.allCards : s.allTopics).get(projectId).c;
    if (!(total > 0)) return null;
    return { done: Math.max(0, total - verdict.open), total };
}

/**
 * The course's work day by day since its start, in the verdict's unit: the
 * chart under the plan's strip. `days` holds each day with work on the
 * learner's calendar; `base` is what was done before the start or has no day
 * (a skipped topic, a card met with no review kept), so `base` plus the days
 * ends on `workSoFar`'s count. Null where the strip is not drawn, and for a
 * course with no start before today: it has no history to draw.
 *
 * @param {{ band: string, unit: string, open: number }} verdict
 * @param {{ work?: { done: number, total: number } | null, today?: string, now?: number, timeZone?: string }} [opts]
 *   `work`: `workSoFar`'s answer when the caller already has it.
 * @returns {{ from: string, to: string, base: number, days: { day: string, count: number }[] } | null}
 */
export function workOverTime(projectId, verdict, { work: known, today = null, now = Date.now(), timeZone = learnerTimeZone() } = {}) {
    const work = known === undefined ? workSoFar(projectId, verdict) : known;
    if (!work) return null;
    const s = statements();
    today ??= studyToday({ now, timeZone });
    const from = s.projectStart.get(projectId)?.start_date;
    if (!from || !(from < today)) return null;
    const rows = (verdict.unit === 'cards' ? s.courseCardsMet : s.courseTopicsClosed).all(projectId);
    const perDay = new Map();
    for (const day of toDays(rows, timeZone)) {
        if (day >= from && day <= today) perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    const days = [...perDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, count]) => ({ day, count }));
    const dated = days.reduce((sum, d) => sum + d.count, 0);
    return { from, to: today, base: Math.max(0, work.done - dated), days };
}
