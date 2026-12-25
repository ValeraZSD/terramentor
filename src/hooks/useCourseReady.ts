import { useLayoutEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import type { AITaskSummary } from '../types';
import { NO_COURSES, calmFor, courseReady, courseToAsk, keepWritten, type CourseReady, type WrittenCourses } from '../utils/courseReady';
import { useFirstLesson } from '../components/creation/useFirstLesson';

/**
 * What the task bar says while the app prepares a course that was just written,
 * or null when the bar speaks for the tasks themselves (`utils/courseReady.ts`);
 * and the courses just written, while nothing in the list asks for the learner.
 *
 * "You can study now" is said on the same answer the creation screen offers
 * Start Studying on, and it is asked from the moment the course has an id, so
 * it is there by the time the writing ends.
 */
export function useCourseReady(tasks: AITaskSummary[]): { ready: CourseReady | null; calm: WrittenCourses } {
    const projects = useStore(s => s.projects);
    // Seen in the list once: a course the list has not loaded yet is not a deleted one.
    const [listed] = useState(() => new Set<number>());
    const [written, setWritten] = useState(NO_COURSES);
    const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
    // Before the paint: the row must not say "4 AI tasks" for a frame first.
    useLayoutEffect(() => {
        const now = new Set(projects.map(p => p.id));
        now.forEach(id => listed.add(id));
        setWritten(was => keepWritten(was, tasks, id => listed.has(id) && !now.has(id)));
    }, [tasks, projects, listed]);
    const asked = courseToAsk(tasks, written);
    const opens = useFirstLesson(asked, asked != null);
    useLayoutEffect(() => {
        if (asked != null && opens) setOpened(was => (was.has(asked) ? was : new Set(was).add(asked)));
    }, [asked, opens]);
    const before = asked != null && opened.has(asked);
    const name = projects.find(p => p.id === asked)?.name ?? null;
    return useMemo(() => ({ ready: courseReady(tasks, written, opens, before, { id: asked, name }), calm: calmFor(tasks, written) }), [tasks, written, opens, before, asked, name]);
}
