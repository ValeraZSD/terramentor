// /api/projects/:projectId/study-dashboard.
import db from '../database.js';
import { calculatePace, daysBetween } from '../scheduling.js';
import { structuralChildren, workLeaves, WAITING_CONTAINER } from '../today.js';
import { deckCounts, reviewDue } from '../decks.js';
import { isPagination, TOPIC_NODE } from '../nodeRole.js';
import { projectProgress, topicFraction, topicWeight, TAUGHT_SQL } from '../progress.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed } from '../clientError.js';
import { isReadyToProve } from '../readyToProve.js';
import { getGateConfig } from '../settingsStore.js';
import { studyToday } from '../studyDay.js';
import { refreshTopicDates } from '../topicDates.js';
import { headStartFor, reviewPlanned } from '../headStart.js';
import { hasPhaseSql, isWrittenInPhases } from '../creationState.js';
import { courseWriter } from '../itemReports.js';

const app = routeTable('studyDashboard');

app.get('/api/projects/:projectId/study-dashboard', (req, res) => {
    const { projectId } = req.params;
    const project = db.prepare('SELECT * FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) return res.status(404).json(keyed('Project not found'));

    try {
        const todayDate = studyToday();
        const gate = getGateConfig();
        refreshTopicDates({ today: todayDate });
        const allNodes = db.prepare(`
            SELECT n.id, n.parent_id, n.title, n.status, n.is_note,
                   n.scheduled_start, n.scheduled_end,
                   -- a phase or section still waiting for its topics (today.js)
                   (${WAITING_CONTAINER}) AS waiting
            FROM plan_nodes n WHERE n.project_id = ? AND n.is_note = 0
            ORDER BY n.position, n.id
        `).all(projectId);

        const todaySchedule = [];
        const overdueTopics = [];

        // Only leaves are schedulable work. `allNodes` excludes notes, so a row
        // is a leaf iff no other row lists it as parent_id.
        const scheduleParentIds = new Set(allNodes.map(n => n.parent_id).filter(id => id != null));

        for (const node of allNodes) {
            if (node.status === 'completed' || node.status === 'skipped') continue;
            if (!node.scheduled_start || !node.scheduled_end) continue;
            if (scheduleParentIds.has(node.id) || node.waiting) continue;

            if (node.scheduled_end < todayDate) {
                const daysOverdue = daysBetween(node.scheduled_end, todayDate);
                overdueTopics.push({
                    id: node.id,
                    title: node.title,
                    status: node.status,
                    scheduled_end: node.scheduled_end,
                    parent_id: node.parent_id,
                    daysOverdue,
                });
            } else if (node.scheduled_start <= todayDate && node.scheduled_end >= todayDate) {
                todaySchedule.push({
                    id: node.id,
                    title: node.title,
                    status: node.status,
                    scheduled_start: node.scheduled_start,
                    scheduled_end: node.scheduled_end,
                    parent_id: node.parent_id,
                });
            }
        }

        const flashcardStats = db.prepare(`
            SELECT
                COUNT(*) as totalCards,
                SUM(CASE WHEN ${reviewDue('f')} THEN 1 ELSE 0 END) as dueCount,
                SUM(CASE WHEN f.difficulty >= 3 THEN 1 ELSE 0 END) as weakCount,
                SUM(CASE WHEN f.last_interval > 0 THEN 1 ELSE 0 END) as reviewedCount,
                SUM(CASE WHEN f.last_interval > 0 AND f.difficulty < 3 THEN 1 ELSE 0 END) as retainedCount
            FROM live_flashcards f
            JOIN live_nodes n ON n.id = f.node_id
            WHERE n.project_id = ?
        `).get(projectId);

        // One deck per top-level category, counting cards on the category or
        // any descendant (the tree nests to any depth).
        const deckRows = db.prepare(`
            WITH RECURSIVE subtree AS (
                SELECT id, id as root_id FROM live_nodes nodes
                WHERE project_id = ? AND parent_id IS NULL AND is_note = 0
                UNION ALL
                SELECT n.id, s.root_id FROM live_nodes n
                JOIN subtree s ON n.parent_id = s.id
            )
            SELECT
                cat.id as categoryId,
                cat.title as categoryTitle,
                COUNT(f.id) as totalCards,
                SUM(CASE WHEN ${reviewDue('f')} THEN 1 ELSE 0 END) as dueCount,
                SUM(CASE WHEN f.difficulty >= 3 THEN 1 ELSE 0 END) as weakCount
            FROM subtree s
            JOIN live_nodes cat ON cat.id = s.root_id
            JOIN live_flashcards f ON f.node_id = s.id
            GROUP BY cat.id
            HAVING totalCards > 0
            ORDER BY cat.position
        `).all(projectId);

        // Retention = share of *reviewed* cards that are still in good standing
        // (difficulty < 3). Null until at least one card has been reviewed, so we
        // don't imply 100% retention on a brand-new, never-reviewed deck.
        const reviewedCount = flashcardStats?.reviewedCount || 0;
        // The same counts the card panel draws, from the function the session is
        // served by (server/decks.js). `dueCount` is reviews owed and
        // `newAvailable` is how many unseen cards today's allowance permits: two
        // kinds of work that must not be merged.
        const queueCounts = deckCounts(projectId);
        const flashcardSummary = {
            totalCards: flashcardStats?.totalCards || 0,
            dueCount: queueCounts.dueReviews,
            newAvailable: queueCounts.newAvailable,
            newPerDay: queueCounts.newPerDay,
            introducedToday: queueCounts.introducedToday,
            weakCount: flashcardStats?.weakCount || 0,
            retention: reviewedCount > 0
                ? Math.round(((flashcardStats?.retainedCount || 0) / reviewedCount) * 100)
                : null,
            decks: deckRows,
        };

        const weakTopics = db.prepare(`
            SELECT
                n.id as node_id,
                n.title,
                ROUND(AVG(qa.score * 100.0 / qa.total)) as avg_score,
                COUNT(*) as attempt_count
            FROM quiz_attempts qa
            JOIN live_quizzes q ON q.id = qa.quiz_id
            JOIN live_nodes n ON n.id = q.node_id
            WHERE n.project_id = ?
            GROUP BY q.node_id
            HAVING avg_score < 70
            ORDER BY avg_score ASC
            LIMIT 10
        `).all(projectId);

        const recentAttempts = db.prepare(`
            SELECT
                qa.score,
                qa.total,
                n.title as node_title,
                q.title as quiz_title,
                qa.created_at
            FROM quiz_attempts qa
            JOIN live_quizzes q ON q.id = qa.quiz_id
            JOIN live_nodes n ON n.id = q.node_id
            WHERE n.project_id = ?
            ORDER BY qa.created_at DESC
            LIMIT 10
        `).all(projectId);

        const quizStats = db.prepare(`
            SELECT 
                COUNT(DISTINCT q.id) as totalQuizzes,
                ROUND(AVG(qa.score * 100.0 / qa.total)) as averageScore
            FROM live_quizzes q
            JOIN live_nodes n ON n.id = q.node_id
            LEFT JOIN quiz_attempts qa ON qa.quiz_id = q.id
            WHERE n.project_id = ?
        `).get(projectId);

        const quizSummary = {
            totalQuizzes: quizStats?.totalQuizzes || 0,
            averageScore: quizStats?.averageScore ?? null,
            weakTopics,
            recentAttempts,
        };

        let pace = null;
        if (project.start_date && project.deadline) {
            pace = calculatePace(projectId);
        }

        const allProjectNodes = db.prepare('SELECT * FROM live_nodes nodes WHERE project_id = ? AND is_note = 0').all(projectId);
        // Progress is measured over work leaves only (`workLeaves`, today.js),
        // never branch nodes or a slice of an imported deck's card order, so it
        // matches the project card and pace.
        const leafNodes = workLeaves(allProjectNodes);
        const completedNodes = leafNodes.filter(n => n.status === 'completed' || n.status === 'skipped').length;
        const totalNodes = leafNodes.length;
        // The count stays a count of topics somebody closed; the percentage is
        // the shared one (server/progress.js), which also credits cards met.
        const progressPercent = Math.round(projectProgress(projectId).fraction * 100);

        let daysUntilDeadline = null;
        if (project.deadline) {
            daysUntilDeadline = daysBetween(todayDate, project.deadline);
        }

        // Oldest due date first, in the course's stream order (`getFocusNodes`,
        // server/feed.js: `scheduled_end, id`). `position` is a place among
        // siblings only.
        overdueTopics.sort((a, b) => a.scheduled_end.localeCompare(b.scheduled_end) || a.id - b.id);

        const cappedOverdueTopics = overdueTopics.slice(0, 3);
        // Ranked as overdue all the same; the ones shown (and "Next up", which
        // is the first of them) say ready to prove and offer the check
        // (server/readyToProve.js). Asked after the cut, of what is drawn.
        for (const t of cappedOverdueTopics) t.readyToProve = isReadyToProve(t, todayDate, gate);

        let heroTask = null;
        if (overdueTopics.length > 0) {
            heroTask = overdueTopics[0];
        } else if (todaySchedule.length > 0) {
            heroTask = todaySchedule[0];
        } else {
            // Select the first incomplete leaf (child_count = 0): a parent whose
            // children are all completed still has status != 'completed' but is not
            // actionable. Ordered as Start Studying serves them when nothing is due
            // (`getFocusNodes`, server/feed.js): soonest start first, then
            // unscheduled in creation order.
            const allNodesForHero = db.prepare(`
        SELECT n.id, n.title, n.status, n.scheduled_start, n.scheduled_end, n.parent_id,
               (SELECT COUNT(*) FROM live_nodes c WHERE c.parent_id = n.id AND c.is_note = 0) as child_count
        FROM plan_nodes n
        WHERE n.project_id = ? AND n.is_note = 0 AND ${TOPIC_NODE}
          AND n.status NOT IN ('completed', 'skipped')
          -- A phase still waiting for its sections is childless too: "Next
          -- up" named "Phase 2" while the course was written (today.js).
          AND NOT ${WAITING_CONTAINER}
        ORDER BY CASE WHEN n.scheduled_start IS NULL THEN 1 ELSE 0 END,
                 n.scheduled_start ASC, n.id ASC
    `).all(projectId);
            const firstLeaf = allNodesForHero.find(n => n.child_count === 0);
            if (firstLeaf) {
                heroTask = firstLeaf;
            }
        }
        // A head start does not move "Next up": the seed is no proof. It changes
        // what the work is, a short review whose mastery check is offered first,
        // and the page says so (server/headStart.js). `review` only when the plan
        // was written as one; `spent` ends the offer. A copy, since the hero is
        // also a row of another list.
        if (heroTask) {
            const headStart = headStartFor(heroTask.id);
            heroTask = {
                ...heroTask,
                headStart: headStart
                    ? { ...headStart, review: reviewPlanned([heroTask.id]).has(heroTask.id) }
                    : null,
            };
        }

        const topCategories = db.prepare(`
    SELECT id, title FROM live_nodes nodes
    WHERE project_id = ? AND parent_id IS NULL AND is_note = 0
    ORDER BY position ASC
`).all(projectId);

        // A course with no phases has no phase progress: every top row is a
        // topic. A course written in phases keeps its rows while it is written
        // and after a run that stopped before its sections
        // (server/creationState.js). Mirrors `isOneLevelCourse` in
        // src/utils/tree.ts.
        const hasPhase = db.prepare(`SELECT ${hasPhaseSql('?')}`).pluck().get(projectId);
        const buildingPhases = isWrittenInPhases(project);
        const oneLevel = topCategories.length > 0 && !hasPhase && !buildingPhases;

        const milestones = oneLevel ? [] : topCategories.map(cat => {
            const allSubNodes = db.prepare(`
        WITH RECURSIVE descendants AS (
            SELECT id, parent_id, status, is_note, role FROM live_nodes nodes WHERE id = ?
            UNION ALL
            SELECT n.id, n.parent_id, n.status, n.is_note, n.role FROM live_nodes n
            JOIN descendants d ON n.parent_id = d.id
        )
        SELECT d.id, d.parent_id, n.title, d.status, d.is_note, d.role,
               -- …and what its cards say, because a topic whose content is
               -- cards is finished by meeting them, not by being ticked
               -- (server/progress.js).
               (SELECT COUNT(*) FROM live_flashcards f WHERE f.node_id = d.id) AS cards,
               (SELECT COUNT(*) FROM live_flashcards f WHERE f.node_id = d.id
                  AND f.review_count > 0 AND f.last_reviewed IS NOT NULL) AS seen,
               (SELECT COUNT(*) FROM live_flashcards f WHERE f.node_id = d.id AND f.origin = 'lesson') AS lesson_cards,
               -- …and whether it teaches, which decides its WEIGHT. Without it
               -- a taught topic carrying ten cards weighed ten here and one in
               -- the tree beside this bar (53% against 69% on one phase).
               ${TAUGHT_SQL} AS taught
        FROM descendants d
        JOIN live_nodes n ON n.id = d.id
    `).all(cat.id);

            const nodeMap = new Map();
            for (const n of allSubNodes) {
                nodeMap.set(n.id, { ...n, children: [] });
            }
            for (const n of allSubNodes) {
                if (n.parent_id && nodeMap.has(n.parent_id)) {
                    nodeMap.get(n.parent_id).children.push(nodeMap.get(n.id));
                }
            }

            // Mirrors the rollup half of `calcProgress` in src/utils/tree.ts,
            // without writing a `progress` field or walking note children; it
            // only returns the pair the milestone bar prints.
            function calcProgress(node) {
                if (node.is_note) {
                    return { total: 0, completed: 0, done: 0, weight: 0 };
                }
                // A slice of card order holds cards and nobody finishes it
                // (server/nodeRole.js), so it counts for nothing.
                if (isPagination(node)) {
                    return { total: 0, completed: 0, done: 0, weight: 0 };
                }
                // Leaf = a non-note node with no non-note children (mirrored by
                // `structuralChildren` in src/utils/tree.ts). Testing
                // `children.length` would count a topic with readings as a
                // parent and report 0/0.
                const structural = structuralChildren(node);
                // A leaf counts 1 and is done by the shared rule: closed by
                // hand, or the share of its cards met (`topicFraction`). Closed
                // count and share done are separate: the bar prints one, the
                // caption the other.
                if (structural.length === 0) {
                    const completed = (node.status === 'completed' || node.status === 'skipped') ? 1 : 0;
                    const weight = topicWeight(node);
                    return { total: 1, completed, done: topicFraction(node) * weight, weight };
                }
                let total = 0;
                let completed = 0;
                let done = 0;
                let weight = 0;
                for (const child of structural) {
                    const p = calcProgress(child);
                    total += p.total;
                    completed += p.completed;
                    done += p.done;
                    weight += p.weight;
                }
                return { total, completed, done, weight };
            }

            const root = nodeMap.get(cat.id);
            const { total, completed, done, weight } = root
                ? calcProgress(root)
                : { total: 0, completed: 0, done: 0, weight: 0 };
            const percentage = weight > 0 ? Math.round((done / weight) * 100) : 0;

            const segments = [];
            const collectLeaves = (node) => {
                if (node.is_note) return;
                // Structural children only, like calcProgress: `children.length`
                // would recurse into notes and push no segment for the topic.
                const structural = structuralChildren(node);
                if (structural.length === 0) {
                    segments.push({
                        id: node.id,
                        title: node.title,
                        completed: node.status === 'completed' || node.status === 'skipped',
                        skipped: node.status === 'skipped',
                    });
                } else {
                    structural.forEach(collectLeaves);
                }
            };
            if (root) collectLeaves(root);

            return {
                id: cat.id,
                title: cat.title,
                percentage,
                completed,
                total,
                segments
            };
        });

        res.json({
            todaySchedule,
            overdueTopics: cappedOverdueTopics,
            heroTask,
            milestones,
            flashcardSummary,
            quizSummary,
            insights: null,
            pace,
            stats: {
                totalNodes,
                completedNodes,
                progressPercent,
                writtenBy: courseWriter(projectId, allProjectNodes),
                daysUntilDeadline,
            },
        });
    } catch (err) {
        console.error('[StudyDashboard] Error:', err);
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
