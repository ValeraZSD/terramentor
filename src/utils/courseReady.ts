import type { AITaskSummary } from '../types';

/**
 * THE TASK BAR RIGHT AFTER A COURSE IS WRITTEN.
 *
 * The outline is complete and the app goes on by itself: more lessons, search
 * words, the map. "4 AI tasks · 19%" over that read as "not finished", straight
 * after "Course fully created!". So while nothing in the list is anybody's
 * question, the bar says what the learner can do, and what is being prepared.
 *
 * It says so only while it is true. A course counts once its writing ended
 * well; anything the learner started, another course being written, and any
 * failure give the bar back to the tasks.
 */
export interface CourseReady {
    /** `study`: Study opens on a written lesson. `first`: the first one is being
     *  written. `more`: neither can be said, only that the writer is on it. */
    say: 'study' | 'first' | 'more';
    /** The writer of its lessons and practice is on this course. */
    lessons: boolean;
    /** The course this is about. */
    projectId: number | null;
    projectName: string | null;
    /** What is running, or one that is done, for a course nobody can name. */
    work: AITaskSummary;
}

/** Written while the app was open, oldest first. */
export type WrittenCourses = readonly number[];
export const NO_COURSES: WrittenCourses = [];

const isActive = (t: AITaskSummary) => t.status === 'running' || t.status === 'queued';
export const writesCourse = (t: AITaskSummary) => t.kind === 'create_project' || t.kind === 'short_course';
const isWritten = (t: AITaskSummary) => writesCourse(t) && t.status === 'done' && t.projectId != null;
/** Cut short when an earlier run of the app stopped: no failure, and it waits for its ✕ for days. */
const isLeftBehind = (t: AITaskSummary) => t.failure?.interrupted === true;
/** The app's own work, that nobody pressed anything for. */
const isOwn = (t: AITaskSummary) => t.origin?.surface === 'app';

/**
 * The courses to speak of. A finished creation leaves the list seconds later
 * (its row clears itself), so it is kept while work follows it, and then for
 * as long as `isPause` may last. A course that was deleted goes at once: the
 * work on it may run a little longer.
 */
export function keepWritten(was: WrittenCourses, tasks: AITaskSummary[], deleted: (id: number) => boolean): WrittenCourses {
    const now = tasks.filter(isWritten).map(t => t.projectId!).filter(id => !deleted(id));
    const kept = was.some(deleted) ? was.filter(id => !deleted(id)) : was;
    const add = now.filter((id, i) => !kept.includes(id) && now.indexOf(id) === i);
    return add.length ? [...kept, ...add] : kept;
}

/**
 * Nothing runs or waits, and what is done has left the list. The lesson writer
 * lets the small jobs go first and looks again 8 seconds later (`YIELD_RETRY_MS`),
 * by which time their rows may be gone. A pause longer than this is the end: the
 * next thing the app does by itself is not about a new course.
 */
export const PAUSE_MS = 20_000;
export const isPause = (tasks: AITaskSummary[]) => !tasks.some(t => isActive(t) || t.status === 'done');

/** The written courses, while nothing in the list is anybody's question: no failure, nothing the learner started. */
export function calmFor(tasks: AITaskSummary[], written: WrittenCourses): WrittenCourses {
    return tasks.every(t => isLeftBehind(t) || (t.status !== 'error' && (isWritten(t) || isOwn(t)))) ? written : NO_COURSES;
}

/** Its outline is still being written. */
export const isBeingWritten = (tasks: AITaskSummary[], id: number | null) => id != null && tasks.some(t => writesCourse(t) && isActive(t) && t.projectId === id);

/** The lesson writer, where it is on one of these courses. */
const lessonsOf = (tasks: AITaskSummary[], written: WrittenCourses) =>
    tasks.find(t => t.kind === 'feed' && isActive(t) && t.projectId != null && written.includes(t.projectId));

/** Whose first lesson to ask about: the course being prepared, else the one
 *  being written, so the answer is there when the writing ends. */
export function courseToAsk(tasks: AITaskSummary[], written: WrittenCourses): number | null {
    return lessonsOf(tasks, written)?.projectId
        ?? written[written.length - 1]
        ?? tasks.find(t => writesCourse(t) && t.status === 'running' && t.projectId != null)?.projectId
        ?? null;
}

/**
 * `opens` is the answer for `courseToAsk`: does its Study open on a written
 * lesson, null while nobody knows. `opened`: it has before. The question is
 * about the topic the learner is on, so a no after a yes is a later topic (or
 * a lesson being written again), never the first lesson. `about` is that course.
 */
export function courseReady(tasks: AITaskSummary[], written: WrittenCourses, opens: boolean | null, opened: boolean, about: { id: number | null; name: string | null }): CourseReady | null {
    if (!calmFor(tasks, written).length) return null;
    const lessons = lessonsOf(tasks, written);
    const work = lessons ?? tasks.find(t => t.status === 'running') ?? tasks.find(isActive)
        // Between two jobs the bar keeps its words: "Finished" for a few seconds would be no news.
        ?? tasks.find(t => t.status === 'done');
    if (!work || (!opens && !lessons)) return null;
    const say = opens ? 'study' : opens === false && !opened ? 'first' : 'more';
    return { say, lessons: !!lessons, projectId: lessons?.projectId ?? about.id, projectName: lessons?.projectName ?? about.name, work };
}
