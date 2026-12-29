import { useEffect, useRef } from 'react';
import { useStore } from '../store';

/**
 * Read the course list again whenever the tasks behind `key` (`taskStateKey`)
 * move. Leaving the list counts too: a page that was offline when the task
 * ended sees only that it is gone. No task at all reads nothing. `alsoRead` is
 * read with it, for a page that shows more than the list (never made inline).
 */
export function useReloadWithTasks(key: string, alsoRead?: () => Promise<void>) {
    const loadProjects = useStore(s => s.loadProjects);
    const last = useRef('');
    useEffect(() => {
        if (key === last.current) return;
        last.current = key;
        void loadProjects({ silent: true });
        void alsoRead?.().catch(() => { /* the next load of the page has it */ });
    }, [key, loadProjects, alsoRead]);
}
