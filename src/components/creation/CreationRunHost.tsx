/**
 * Mounted once in the app frame (Layout): picks up the creation runs the server
 * is still working on after a reload, and draws the screen of whichever run is
 * open. At the root, not in the projects grid, because a run is reached from
 * the task dock on any page and must survive leaving the grid.
 *
 * The screen itself is lazy: it carries the tree, the log and their icons, and
 * the app frame is in the entry chunk. The New course form fetches it as it opens
 * (`preloadCreationRunView`), and the globe once a course is described there
 * (`prepareCreationGlobe`), so Create finds them here; once here it is rendered
 * directly, never through a suspending `lazy`.
 */
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { reattachCreationRuns, useCreationRuns } from './creationRuns';

let loaded: ComponentType | null = null;
const load = () => import('./CreationRunView').then(m => { loaded = m.default; return m; });
/** Has the run screen ready while a form that opens it is on show. */
export function preloadCreationRunView() {
    void load().catch(() => { });
}
/** Has the globe ready too, and asks the model whether there will be one. */
export function prepareCreationGlobe() {
    void load().then(view => view.prepareRunView()).catch(() => { });
}
const LazyCreationRunView = lazy(load);

export default function CreationRunHost() {
    const viewing = useCreationRuns(s => s.viewing);
    useEffect(() => { void reattachCreationRuns(); }, []);
    if (!viewing) return null;
    const Loaded = loaded;
    if (Loaded) return <Loaded />;
    return (
        <Suspense fallback={null}>
            <LazyCreationRunView />
        </Suspense>
    );
}
