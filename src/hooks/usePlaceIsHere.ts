import { useSyncExternalStore } from 'react';
import { useStore } from '../store';
import { placeRoute, type TaskPlace } from '../utils/taskPlace';

const readLocation = () => window.location.pathname + window.location.hash;
const subscribeLocation = (onChange: () => void) => {
    window.addEventListener('popstate', onChange);
    window.addEventListener('hashchange', onChange);
    return () => {
        window.removeEventListener('popstate', onChange);
        window.removeEventListener('hashchange', onChange);
    };
};

/** The course whose pages the reader is on, or null. */
export function useCourseHere(): number | null {
    const where = useSyncExternalStore(subscribeLocation, readLocation);
    return Number(/^\/project\/(\d+)(?=[/#]|$)/.exec(where)?.[1] ?? NaN) || null;
}

/** Whether the reader is in this course's lessons: a button that goes there would do nothing. */
export function useStudyHere(id: number | null): boolean {
    const where = useSyncExternalStore(subscribeLocation, readLocation);
    return id != null && new RegExp(`^/project/${id}/study/?(?=#|$)`).test(where);
}

const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

/**
 * Whether a task's place is the page the reader is already on: a button that
 * goes there would do nothing when pressed. The assistant counts while its
 * drawer is open; a creation run never does, because its button opens that
 * run's screen over this page. Shared by the task bar's "Open" and the task
 * record's own button, so the two cannot disagree.
 *
 * Read from `window.location` (the app runs a BrowserRouter with no base),
 * because the record is also mounted where no router is: the dock harness.
 * Back, Forward and a hash change are followed; a move made by the app's own
 * router is read on the render it causes.
 */
export function usePlaceIsHere(): (place: TaskPlace | null) => boolean {
    const assistantOpen = useStore(s => s.assistantOpen);
    const where = useSyncExternalStore(subscribeLocation, readLocation);
    return place => {
        if (!place) return false;
        if (place.go === 'assistant') return assistantOpen;
        const route = placeRoute(place);
        if (!route) return false;
        const [path, fragment] = route.split('#');
        const [pathname, hash = ''] = where.split('#');
        // A section's own sub-anchor (`#ai/models-jobs` under `#ai`) is
        // still that section: the button would go nowhere from there.
        return trim(path) === trim(pathname)
            && (fragment === undefined || hash === fragment || hash.startsWith(`${fragment}/`));
    };
}
