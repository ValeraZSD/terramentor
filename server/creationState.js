// server/creationState.js — is the app still writing this course in phases,
// and does the course have any phase at all.
//
// A creation in phases writes `projects.creation_finished` 0 when it starts (a
// new run with its INSERT, a continued one as it resumes) and 1 when it
// completes (routes/createProject.js). A course written in one call
// (shortCourses.js `writeCourse`) gets 1 with its topics, and so does an
// imported course (no run of this library writes it). So 0, and nothing
// else, means a run in phases started on this course and has not finished: it
// is being written now, or it stopped (failed, cancelled, the app closed) and
// "Continue creating" can finish it. Its phases and sections are childless
// only because their children are not written yet.
//
// Two other flags look like this one and are not:
//  - `ai_generating` says a run of either kind is writing the course at this
//    moment. A course written in one call is never in phases, and has no rows
//    at all until its call is answered.
//  - `made_from` says where a course came from. That is provenance only: a
//    short course the learner gave a phase keeps it, and is a course in phases.
// NULL is a course no run has finished or started since the column came: one
// the learner made, a card project, a course written in one call whose call
// failed (it keeps its Retry), or an older course. The continue offer reads
// such a course from its outline (createProject.js `creationUnfinished`).
//
// Imports nothing, so database.js and every route can use it. Mirrored by
// `isWrittenInPhases` in src/utils/tree.ts.

/** Is this project row (it must carry `creation_finished`) being written in phases? */
export function isWrittenInPhases(project) {
    return project?.creation_finished === 0;
}

/** The same test in SQL, over a `projects` row aliased `alias`. */
export const writtenInPhasesSql = (alias) => `${alias}.creation_finished = 0`;

/**
 * Whether a course has a phase: a top row with a row under it. Notes count on
 * neither side (a note is never a phase, and a note under a topic leaves it a
 * topic). `projectId` is a SQL expression: `'?'`, or a column such as `'p.id'`.
 * A course with no phase, and not being written in phases, is one level: its
 * top rows are its topics. Mirrors `isOneLevelCourse` in src/utils/tree.ts.
 */
export const hasPhaseSql = (projectId) => `EXISTS (
    SELECT 1 FROM live_nodes c JOIN live_nodes par ON par.id = c.parent_id
    WHERE par.project_id = ${projectId} AND par.parent_id IS NULL AND par.is_note = 0 AND c.is_note = 0
)`;
