import { useLayoutEffect, useMemo, useState } from 'react';
import type { AITaskSummary } from '../types';
import { NO_COURSES, courseReady, courseToAsk, keepWritten, type CourseReady } from '../utils/courseReady';
import { useFirstLessonWritten } from '../components/creation/useFirstLesson';

/**
 * What the task bar says while the app prepares a course that was just written,
 * or null when the bar speaks for the tasks themselves (`utils/courseReady.ts`).
 *
 * "You can study now" is said on the same answer the creation screen offers
 * Start Studying on, and it is asked from the moment the course has an id, so
 * it is there by the time the writing ends.
 */
export function useCourseReady(tasks: AITaskSummary[]): CourseReady | null {
    const [written, setWritten] = useState(NO_COURSES);
    // Before the paint: the row must not say "4 AI tasks" for a frame first.
    useLayoutEffect(() => { setWritten(was => keepWritten(was, tasks)); }, [tasks]);
    const asked = courseToAsk(tasks, written);
    const canStudy = useFirstLessonWritten(asked, asked != null);
    return useMemo(() => courseReady(tasks, written, canStudy), [tasks, written, canStudy]);
}
