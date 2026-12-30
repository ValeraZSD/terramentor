// server/projectSummary.js — the project row every grid, sidebar and picker
// renders: progress counts, card counts, due reviews, schedule, teaching.
//
// Kept apart from server/index.js so tools/role-gates.mjs can gate the counts
// directly.

import db from './database.js';
import { LEAF_NODE } from './today.js';
import { TOPIC_NODE, projectTeaches } from './nodeRole.js';
import { getRetention, reviewDue } from './decks.js';
import { getScheduleSummary } from './scheduling.js';
import { projectProgressById } from './progress.js';
import { celebratedProjects, clearCelebrated } from './completion.js';
import * as tasks from './tasks.js';
import { isWrittenInPhases } from './creationState.js';

/**
 * Where a course made from a link, a file or a title (`made_from`) stands
 * while its topics are written in one call (server/shortCourses.js):
 * `building` while that call runs or waits its turn, `failed` when it ended
 * with no topics (the card offers Try again). Null once that call finished
 * (`creation_finished` 1, even if its topics were deleted later), while a run
 * in phases writes it (that run has its own screen), once it has topics, and
 * for every other course (server/creationState.js).
 */
export function creationState(project) {
    if (!project.made_from || project.creation_finished === 1 || isWrittenInPhases(project) || project.node_count) return null;
    return project.ai_generating || tasks.findActive({ kind: 'short_course', projectId: project.id }) ? 'building' : 'failed';
}

// Counts come in two flavours:
//
//   node_count / completed_count — STRUCTURAL leaves (what tools/leaf-invariant.mjs
//   pins).
//   topic_count / completed_topic_count — units of WORK: leaves that are things to
//   know, not slices of an imported deck's card order. Every progress % the learner
//   sees is this pair.
//
// Both are scoped to leaves because section headers are containers nobody completes.
//
// The subqueries are pre-aggregated per project: nodes × flashcards fans out, and
// COUNT(DISTINCT) over that product hides the cost.
// Built per read, never at load: the cards asked for change with the day
// (server/catchUp.js).
const projectSummarySql = () => `
    SELECT
        p.*,
        COALESCE(nc.node_count, 0) as node_count,
        COALESCE(nc.completed_count, 0) as completed_count,
        COALESCE(nc.topic_count, 0) as topic_count,
        COALESCE(nc.completed_topic_count, 0) as completed_topic_count,
        nc.last_done_at as last_done_at,
        COALESCE(fc.due_flashcard_count, 0) as due_flashcard_count,
        COALESCE(cc.card_count, 0) as card_count,
        COALESCE(cc.seen_card_count, 0) as seen_card_count,
        COALESCE(ph.phase_count, 0) as phase_count,
        -- About what its pictures and sounds weigh, said before a download.
        (SELECT COALESCE(SUM(size), 0) FROM media_files m WHERE m.project_id = p.id) as files_bytes,
        -- A word list of it still waits for words or meanings
        -- (server/wordListDeck.js): with no card yet it is a deck all the same.
        EXISTS (SELECT 1 FROM settings s WHERE s.key = 'word_list_pending_' || p.uuid) as list_waiting
    FROM live_projects p
    LEFT JOIN (
        SELECT n.project_id,
               COUNT(*) as node_count,
               SUM(CASE WHEN n.status IN ('completed', 'skipped') THEN 1 ELSE 0 END) as completed_count,
               -- Leaves that are things to KNOW rather than slices of card
               -- order (server/nodeRole.js). This is what decides whether a
               -- project has a plan worth drawing: one deck import may have
               -- named subdeck topics and another none.
               SUM(CASE WHEN ${TOPIC_NODE} THEN 1 ELSE 0 END) as topic_count,
               -- …and the same set, closed. Counting closures over ALL leaves
               -- let a hand-ticked "Stage 4" advance a course's progress bar
               -- while never being able to complete it.
               SUM(CASE WHEN ${TOPIC_NODE} AND n.status IN ('completed', 'skipped')
                        THEN 1 ELSE 0 END) as completed_topic_count,
               -- When a topic was last closed: the date a finished course
               -- shows on the Finished list, and that list's order.
               MAX(CASE WHEN ${TOPIC_NODE} THEN n.completed_at END) as last_done_at
        FROM live_nodes n
        WHERE ${LEAF_NODE}
        GROUP BY n.project_id
    ) nc ON nc.project_id = p.id
    LEFT JOIN (
        -- Reviews OWED. A never-seen card is not a debt (see reviewDue in
        -- server/decks.js): counting it here is what made a freshly generated
        -- project announce that its owner was hundreds of cards behind.
        SELECT n.project_id, COUNT(*) as due_flashcard_count
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        WHERE ${reviewDue('f')}
        GROUP BY n.project_id
    ) fc ON fc.project_id = p.id
    LEFT JOIN (
        -- Cards, and how many have stopped being strangers. Progress for a
        -- project that is NOT taught is this ratio, not completed over topics:
        -- its stages are never marked complete by hand, so the leaf-status
        -- counters that describe a course correctly read 0% forever.
        SELECT n.project_id,
               COUNT(*) as card_count,
               SUM(CASE WHEN f.review_count > 0 AND f.last_reviewed IS NOT NULL THEN 1 ELSE 0 END) as seen_card_count
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        GROUP BY n.project_id
    ) cc ON cc.project_id = p.id
    LEFT JOIN (
        -- Phases: the rows at the top of a course that hold topics. A row at
        -- the top with nothing in it is a topic, so a course with no phases
        -- counts 0 and its card names only its topics.
        SELECT t.project_id, COUNT(*) as phase_count
        FROM live_nodes t
        WHERE t.parent_id IS NULL AND t.is_note = 0
          AND EXISTS (SELECT 1 FROM live_nodes c WHERE c.parent_id = t.id AND c.is_note = 0)
        GROUP BY t.project_id
    ) ph ON ph.project_id = p.id
    ORDER BY p.position
`;

/** Load every project with its summary counts + schedule, dashboard-ready. */
export function loadProjectSummaries() {
    const projects = db.prepare(projectSummarySql()).all();
    // One pass for the whole grid (server/progress.js), not a query per card.
    const progress = projectProgressById(projects.map(p => p.id));
    const shown = celebratedProjects();
    for (const project of projects) {
        // How much is DONE, counting a card-shaped topic by the cards met on it.
        // `completed_topic_count` stays a count of topics actually closed; only
        // this one is shown as a percentage.
        project.progress_fraction = progress.get(project.id)?.fraction ?? 0;
        // Its ending was shown and there is work to do again: the next ending
        // is a new one. Noticed here because nothing reads the summary of a
        // course that is not finished.
        if (shown.has(project.id) && project.progress_fraction < 1 - 1e-9) clearCelebrated(project.id);
        project.schedule = (project.start_date && project.deadline)
            ? getScheduleSummary(project.id)
            : { hasSchedule: false };
        // May its topics be taught? Decides whether a plan is drawn, whether
        // progress counts topics or cards met, and whether the app nudges for a
        // deadline.
        project.teaches = projectTeaches(project.id);
        // The course's recall target: every review surface schedules its cards
        // with it (`useProjectRetention` in src/utils/projectRetention.ts).
        project.desired_retention = getRetention(project.id);
        project.creation_state = creationState(project);
        // The recalibration baseline is a per-leaf snapshot only
        // server/scheduling.js reads, from the row. It is most of the payload on
        // `p.*`, so it is dropped here rather than by naming every column, which
        // lets a later column still reach the screens.
        delete project.baseline_schedule;
    }
    return projects;
}
