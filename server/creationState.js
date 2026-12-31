// server/creationState.js — is the app still writing this course in phases, and
// does it have a phase at all.
//
// `projects.creation_finished` is 0 when a run in phases starts or resumes and 1
// when it completes (routes/createProject.js). A course written in one call
// (shortCourses.js `writeCourse`) or imported gets 1. So 0 alone means a run in
// phases started and has not finished: it is being written now, or it stopped
// and "Continue creating" can finish it. Its phases and sections are childless
// only because their children are not written yet.
//
// Not the same as:
//  - `ai_generating`: a run of either kind is writing the course right now.
//  - `made_from`: provenance only.
// NULL: no run has finished or started (learner-made, card project, one-call
// course whose call failed, older course). The continue offer reads its outline
// (createProject.js `creationUnfinished`).
//
// Imports nothing, so database.js and every route can use it. Mirrored by
// `isWrittenInPhases` in src/utils/tree.ts.

/** Is this project row (it must carry `creation_finished`) being written in phases? */
export function isWrittenInPhases(project) {
    return project?.creation_finished === 0;
}

/**
 * What the changes of a finished course's parts added to it (server/courseParts.js),
 * as SQL over `nodes` ids of project `?`: a course that was finished has nothing
 * else for a continued run to write. No row: no such change stands.
 */
export const partsAddedSql = `SELECT j.value FROM assistant_edits e, json_each(e.after, '$.created') j
    WHERE e.kind = 'parts' AND e.target_id = ? AND e.undone_at IS NULL`;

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
