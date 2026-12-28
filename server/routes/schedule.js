// /api/schedule and a project's schedule, recalibration, pace and weights.
//
// Mounted in 2 blocks (see createApp in server/app.js), because the server
// registers other areas' routes between them and Express matches in registration
// order. A new route goes in the block it belongs with.
import db from '../database.js';
import {
    allocateSchedule, calculatePace, lockedDeadlineError, persistSchedule, readStudyDays,
    recalibrateSchedule, removeSchedule, scheduleWindowError, countStudyDays,
} from '../scheduling.js';
import { projectCountsInCards } from '../progress.js';
import { OPEN_WORK_LEAF, WORK_LEAF } from '../today.js';
import { isNodeWeight } from '../curriculumSchema.js';
import { projectTeaches } from '../nodeRole.js';
import { requireProject } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, errorFields, keyed } from '../clientError.js';
import { studyToday } from '../studyDay.js';
import { refreshTopicDates } from '../topicDates.js';
import { libraryPace, newCoursePace, projectVerdict, weekSoFar, workOverTime, workSoFar } from '../pace.js';
import { libraryCapacity } from '../capacity.js';

let openTopic = null;
const openTopicStmt = () => (openTopic ??= db.prepare(`
    SELECT 1 FROM live_nodes n WHERE n.project_id = ? AND ${OPEN_WORK_LEAF} LIMIT 1
`));

const app = routeTable('schedule');

/**
 * Cross-project scheduling overview: one row per project for the schedule
 * board, which shares one time axis.
 *
 * It returns how many open leaves a drag would reschedule (the confirm dialog
 * quotes it) and the actual extent of the scheduled topics.
 * `projects.start_date` / `deadline` are the declared window, and the topics'
 * own dates can disagree with it (after a manual node edit, or a window moved
 * without rescheduling). Both are returned so the client draws the drift.
 */
app.get('/api/schedule/overview', (req, res) => {
    try {
        const projects = db.prepare(`
            SELECT id, uuid, name, color, icon, position, status,
                   start_date, deadline, deadline_fixed, study_days
            FROM live_projects projects
            WHERE COALESCE(status, 'active') != 'archived'
            ORDER BY position ASC, id ASC
        `).all();

        const openCounts = new Map(db.prepare(`
            SELECT n.project_id AS pid, COUNT(*) AS c
            FROM live_nodes n WHERE ${OPEN_WORK_LEAF} GROUP BY n.project_id
        `).all().map(r => [r.pid, r.c]));

        const leafCounts = new Map(db.prepare(`
            SELECT n.project_id AS pid, COUNT(*) AS c
            FROM live_nodes n WHERE ${WORK_LEAF} GROUP BY n.project_id
        `).all().map(r => [r.pid, r.c]));

        refreshTopicDates();
        const extents = new Map(db.prepare(`
            SELECT n.project_id AS pid,
                   MIN(n.scheduled_start) AS first_start,
                   MAX(n.scheduled_end)   AS last_end,
                   COUNT(n.scheduled_start) AS scheduled_count
            FROM plan_nodes n
            WHERE ${WORK_LEAF} AND n.scheduled_start IS NOT NULL
            GROUP BY n.project_id
        `).all().map(r => [r.pid, r]));

        // Cards, and how many have been met: the same pair, by the same rule,
        // as `projectSummarySql` (server/projectSummary.js). A card
        // collection has no topics to count. Grouped in one pass: nodes ×
        // flashcards fans out when joined.
        const cardCounts = new Map(db.prepare(`
            SELECT n.project_id AS pid,
                   COUNT(*) AS cards,
                   SUM(CASE WHEN f.review_count > 0 AND f.last_reviewed IS NOT NULL
                            THEN 1 ELSE 0 END) AS seen
            FROM live_flashcards f
            JOIN live_nodes n ON n.id = f.node_id
            GROUP BY n.project_id
        `).all().map(r => [r.pid, r]));

        // The learner's record, read once for every dated row (server/pace.js).
        const library = projects.some(p => p.deadline) ? libraryPace() : null;
        // The library's one week shared out (server/capacity.js), with each
        // active course's verdict judged once on the same record.
        const capacity = libraryCapacity({ ...(library ? { library } : {}), offers: true });

        const rows = projects.map(p => {
            const ext = extents.get(p.id) || {};
            // Pace uses `calculatePace`, the same function the project card,
            // the study dashboard and the phase bars read. Its `message` is
            // dropped: server text stays English and the client builds the
            // sentence through i18n. Only asked of a project with a window;
            // without one it returns `no_schedule`.
            let pace = null;
            if (p.start_date && p.deadline) {
                try {
                    const full = calculatePace(p.id);
                    pace = {
                        paceStatus: full.paceStatus,
                        expectedProgress: full.expectedProgress,
                        actualProgress: full.actualProgress,
                        drift: full.drift ?? 0,
                        totalDays: full.totalDays ?? 0,
                    };
                } catch { pace = null; }
            }
            const cc = cardCounts.get(p.id) || {};
            return {
                ...p,
                openLeaves: openCounts.get(p.id) || 0,
                totalLeaves: leafCounts.get(p.id) || 0,
                scheduledLeaves: ext.scheduled_count || 0,
                firstScheduledStart: ext.first_start || null,
                lastScheduledEnd: ext.last_end || null,
                cardCount: cc.cards || 0,
                seenCardCount: cc.seen || 0,
                // Whether its topics may be taught: half of "measured in topics
                // or in cards"; the other half is having no topics.
                teaches: projectTeaches(p.id),
                pace,
                // The date judged against the learner's own pace: needed,
                // recent and best, the band and the offers. Null without a date.
                verdict: capacity.courses.get(p.id)?.verdict
                    ?? (p.deadline ? projectVerdict(p.id, { library }) : null),
                // Its place in the library's week: served (nearest date
                // first), short, waiting behind a nearer date, paused, undated
                // or done, with the weekly share it gets. Null when not active.
                capacity: (() => {
                    const c = capacity.courses.get(p.id);
                    return c ? { status: c.status, share: c.share, rank: c.rank } : null;
                })(),
            };
        });
        // The day the verdicts were judged on, even if midnight passed since.
        res.json({ projects: rows, today: library?.today ?? studyToday() });
    } catch (err) {
        console.error('[Schedule overview] Error:', err);
        res.status(500).json(errorBody(err));
    }
});

app.post('/api/projects/:id/schedule', (req, res) => {
    const { id } = req.params;
    // `hoursPerDay` is not read; an older client may still send it and it is
    // ignored.
    const { startDate, deadline, studyDays, deadlineFixed } = req.body;

    if (!startDate || !deadline) return res.status(400).json(keyed('Start date and deadline are required.'));
    if (deadlineFixed !== undefined && typeof deadlineFixed !== 'boolean') {
        return res.status(400).json(apiError('deadlineFixed must be true or false.'));
    }
    const windowError = scheduleWindowError(startDate, deadline);
    if (windowError) return res.status(400).json(keyed(windowError));

    if (studyDays != null && (!Array.isArray(studyDays) || studyDays.length === 0)) {
        return res.status(400).json(keyed('At least one study day must be selected.'));
    }
    // Through the one reader, like PUT /api/projects/:id: deduped, 1–7 only.
    const days = readStudyDays(studyDays == null ? null : JSON.stringify(studyDays));

    if (!requireProject(req, res)) return;
    const lockError = lockedDeadlineError(id, deadline, deadlineFixed);
    if (lockError) return res.status(400).json(keyed(lockError));

    try {
        const reply = (extra) => {
            const updatedProject = db.prepare('SELECT * FROM live_projects projects WHERE id = ?').get(id);
            refreshTopicDates();
            const nodes = db.prepare(`
                SELECT id, project_id, parent_id, title, description, notes, status,
                       is_note, position, scheduled_start, scheduled_end, estimated_weight,
                       completed_at, created_at, updated_at
                FROM plan_nodes WHERE project_id = ?
            `).all(id);
            res.json({ success: true, project: updatedProject, nodes, ...extra });
        };

        // Only the mark changes (same window and study days): it is written
        // alone, since laying the topics out again would refuse when no study
        // day is left before the date.
        const stored = db.prepare('SELECT start_date, deadline, study_days, deadline_fixed FROM live_projects projects WHERE id = ?').get(id);
        if (deadlineFixed !== undefined && stored
            && stored.start_date === startDate && stored.deadline === deadline
            && readStudyDays(stored.study_days).join() === days.join()
            && !!stored.deadline_fixed !== deadlineFixed) {
            db.prepare('UPDATE projects SET deadline_fixed = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(deadlineFixed ? 1 : 0, id);
            return reply({ warnings: [], stats: null });
        }

        const result = allocateSchedule(id, startDate, deadline, days);
        if (!result.success) return res.status(400).json(errorFields(result));
        // A course under way with open topics and no study day left before
        // its date: the plan this write asks for cannot be laid.
        const today = studyToday();
        if (startDate < today && deadline >= today && !projectCountsInCards(id)
            && countStudyDays(today, deadline, days) === 0 && openTopicStmt().get(id)) {
            return res.status(400).json(keyed('No valid study days remaining between today and deadline.'));
        }

        // The one write path for a window: window, study week and lock. No
        // topic date is written; readers derive them from this row and the
        // record (server/topicDates.js).
        db.transaction(() => {
            persistSchedule(id, result.assignments, result.baselineSnapshot, {
                startDate, deadline, studyDays: days,
            });
            if (deadlineFixed !== undefined) {
                db.prepare('UPDATE projects SET deadline_fixed = ? WHERE id = ?').run(deadlineFixed ? 1 : 0, id);
            }
        })();

        reply({ warnings: result.warnings, stats: result.stats });
    } catch (err) {
        console.error('[Schedule] Error:', err);
        res.status(500).json(errorBody(err));
    }
});

app.post('/api/projects/:id/recalibrate', (req, res) => {
    const { id } = req.params;
    if (!requireProject(req, res)) return;

    try {
        const result = recalibrateSchedule(id);
        if (!result.success) {
            return res.status(400).json({ ...errorFields(result), suggestedDeadline: result.suggestedDeadline });
        }
        if (result.unchanged) return res.json({ success: true, message: 'All tasks completed!', unchanged: true });

        // Nothing to write: open topics already run from today on every read.
        refreshTopicDates();
        const nodes = db.prepare(`
            SELECT id, project_id, parent_id, title, description, notes, status,
                   is_note, position, scheduled_start, scheduled_end, estimated_weight,
                   completed_at, created_at, updated_at
            FROM plan_nodes WHERE project_id = ?
        `).all(id);

        res.json({ success: true, nodes, warnings: result.warnings, stats: result.stats });
    } catch (err) {
        console.error('[Recalibrate] Error:', err);
        res.status(500).json(errorBody(err));
    }
});

// The New course form counts what fits before a picked date with these
// (courseTime.js), the same two facts the creation is sized with.
app.get('/api/pace/new-course', (_req, res) => {
    res.json(newCoursePace());
});

app.get('/api/projects/:id/pace', (req, res) => {
    const { id } = req.params;
    if (!requireProject(req, res)) return;
    try {
        const pace = calculatePace(id);
        // The date judged against the learner's own pace, and the weeks it was
        // judged from (in the verdict's unit), beside the plan-based numbers.
        const library = libraryPace();
        pace.verdict = projectVerdict(id, { library });
        pace.learnerPace = pace.verdict ? library[pace.verdict.unit] : null;
        // This course's work so far this week, for the line under the strip.
        pace.weekSoFar = weekSoFar(id, pace.verdict, { today: library.today });
        // The whole course so far, for the strip's fill and its count.
        pace.workSoFar = workSoFar(id, pace.verdict);
        // And day by day since the start, for the chart under the strip: only
        // when the plan dialog asks (?series=1), as every project load reads
        // this route and a deck's series scans the whole review log.
        if (req.query.series === '1') pace.workOverTime = workOverTime(id, pace.verdict, { work: pace.workSoFar, today: library.today });
        res.json(pace);
    } catch (err) {
        console.error('[Pace] Error:', err);
        res.status(500).json(errorBody(err));
    }
});

export const scheduleRoutes = app.takeRoutes();

app.delete('/api/projects/:id/schedule', (req, res) => {
    const { id } = req.params;
    if (!requireProject(req, res)) return;

    try {
        // A date marked "cannot move" is not removed either: the mark comes
        // off first, as it must before any other change to the date.
        const lockError = lockedDeadlineError(id, null, undefined);
        if (lockError) return res.status(400).json(keyed(lockError));
        // Window, node dates and baseline go; the study week stays (see
        // `removeSchedule` in server/scheduling.js).
        const { nodesCleared } = removeSchedule(id);
        res.json({ success: true, nodesCleared });
    } catch (err) {
        console.error('[Delete Schedule] Error:', err);
        res.status(500).json(errorBody(err));
    }
});

app.put('/api/nodes/:id/weight', (req, res) => {
    const { id } = req.params;
    const { estimated_weight } = req.body;
    if (!isNodeWeight(estimated_weight)) {
        return res.status(400).json(keyed('Weight must be a non-negative number.'));
    }
    try {
        const node = db.prepare('SELECT id FROM live_nodes nodes WHERE id = ?').get(id);
        if (!node) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
        db.prepare(`UPDATE nodes SET estimated_weight = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(estimated_weight, id);
        const updated = db.prepare('SELECT * FROM live_nodes nodes WHERE id = ?').get(id);
        res.json(updated);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const scheduleEditRoutes = app.takeRoutes();
