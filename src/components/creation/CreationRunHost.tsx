/**
 * Mounted once in the app frame (Layout): picks up the creation runs the server
 * is still working on after a reload, and draws the screen of whichever run is
 * open. At the root, not in the projects grid, because a run is reached from
 * the task dock on any page and must survive leaving the grid.
 *
 * The screen itself is lazy: it carries the islands, the tree, the log and
 * their icons, and the app frame is in the entry chunk. The New course form
 * fetches it while it is open (`preloadCreationRunView`), so Create finds it
 * here; once here it is rendered directly, never through a suspending `lazy`.
 * The form also has the picture's graphics programs made beside the page
 * (`prepareScene`), or a browser that meets them for the first time has them
 * to make when Create is pressed.
 */
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { reattachCreationRuns, useCreationRuns } from './creationRuns';

let loaded: ComponentType | null = null;
const load = () => import('./CreationRunView').then(m => { loaded = m.default; return m; });
/** Has the run screen ready while a form that opens it is on show. Returns the
 *  way to let its picture go. */
export function preloadCreationRunView(): () => void {
    let gone = false;
    let release: (() => void) | undefined;
    void Promise.all([load(), import('./CreationScene')])
        .then(([view, scene]) => { if (!gone) { void view.askForPlaces(); release = scene.prepareScene(); } })
        .catch(() => { });
    return () => { gone = true; release?.(); };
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
