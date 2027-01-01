import { useEffect, useState, Suspense } from 'react';
import { Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom';
import { useAppNavigate } from './hooks/useAppNavigate';
import { arrivedByCourseLink, onOpenedCourseLink, openedCourseLink } from './utils/openedCourseLink';
import { useStore } from './store';
import { setAuthRequiredHandler } from './api';
import { useRouterStoreSync } from './hooks/useRouterStoreSync';
import { useShownLocation } from './hooks/useShownLocation';
import AuthGate from './components/AuthGate';
import Layout from './components/Layout';
import PasswordAgainDialog from './components/PasswordAgainDialog';
import ModelPermissionHost from './components/ModelPermissionHost';
import { ErrorBoundary, workspaceFallback } from './components/ErrorBoundary';
import RouteChunk, { preloadRouteChunk } from './components/RouteChunk';
import { preloadScheduleModal } from './components/ScheduleModalHost';
import { preloadCourseOverlays, preloadOverlays } from './components/overlays';
import FeedScreen from './components/feed/FeedScreen';
import UpdatePrompt from './components/UpdatePrompt';
import { useDesktop } from './hooks/useDesktop';
import { useUpdateStatusRefresh } from './hooks/useUpdateStatusRefresh';
import { useCountOpenings } from './hooks/useInstallCount';
import { useSyncWatch } from './hooks/useSyncState';
import { k } from './i18n';
import { isOpenRouterReturn } from './utils/openRouterConnect';
import { isSyncConnectPage } from './utils/syncConnectPage';
import { isSaveShortcut, saveFocusedField } from './utils/escapeKey';
import { afterReads } from './utils/screenSwap';

// Every route except the feed is loaded when it is first opened.
//
// Importing them up front would put the projects grid, the whole workspace,
// the settings screen and the atlas in the entry chunk, to be
// downloaded, parsed and evaluated before the home page could paint, on every
// launch, on a phone included. The feed stays eager because it IS the home
// page — making it lazy would only add a round trip in front of the most
// common launch.
//
// A route that is already cached resolves in the same tick, so this shows no
// fallback on a second visit.
//
// Each one goes through `RouteChunk` rather than a bare `lazy()` inside a bare
// boundary, because a chunk that does not arrive — which here usually means a
// rebuild under an open page — would otherwise leave the reader alternating
// between two error screens whose buttons could not work. See
// `components/RouteChunk.tsx`.
const importProjectsGrid = () => import('./components/ProjectsGrid');
const importWorkspace = () => import('./components/Workspace');
const importSettings = () => import('./components/Settings');
const importAtlas = () => import('./components/AtlasView');
const importTeacher = () => import('./components/live/TeacherView');
const importReview = () => import('./components/ReviewView');
// Seen once per library, so it is not in the entry chunk either.
const importWelcome = () => import('./components/welcome/WelcomeFlow');
const importOpenRouterReturn = () => import('./components/welcome/OpenRouterReturn');
const importSyncConnectPage = () => import('./components/SyncConnectPage');

// The screen the app was opened on starts downloading with the app itself,
// beside the sign-in and settings reads, rather than after them.
function preloadOpeningRoute(path: string): void {
    if (path.startsWith('/project/')) void preloadRouteChunk(k("Workspace"), importWorkspace);
    else if (path === '/projects') void preloadRouteChunk(k("Courses Grid"), importProjectsGrid);
    else if (path === '/settings') void preloadRouteChunk(k("Settings"), importSettings);
    else if (path === '/atlas') void preloadRouteChunk(k("Atlas"), importAtlas);
    else if (path === '/teacher') void preloadRouteChunk(k("Screen teacher"), importTeacher);
    else if (path === '/review') void preloadRouteChunk(k("Review"), importReview);
}
preloadOpeningRoute(window.location.pathname);

/** Deliberately blank rather than a spinner: a chunk off the local disk arrives
 *  in a few milliseconds, and a spinner that flashes for one frame reads as the
 *  app stuttering. The header and rail are already painted around it. */
const RouteFallback = () => <div className="h-full" aria-busy="true" data-code-loading />;

/** A course's Timeline and Calendar tabs are gone; an old link or bookmark to
 *  either opens that course's Dashboard, with the same topic open if it named one. */
function RetiredCourseView() {
    const { projectId, nodeId } = useParams();
    return <Navigate to={`/project/${projectId}/dashboard${nodeId ? `/${nodeId}` : ''}`} replace />;
}

export default function App() {
    const loadProjects = useStore(s => s.loadProjects);
    const loadSettings = useStore(s => s.loadSettings);
    const loadAuth = useStore(s => s.loadAuth);
    const lockApp = useStore(s => s.lockApp);
    const authChecked = useStore(s => s.authChecked);
    const authEnabled = useStore(s => s.authEnabled);
    const authenticated = useStore(s => s.authenticated);
    // Read for the redraw: a first status that came late may name settings kept back (src/refusedSettings.ts).
    useStore(s => s.authExtra);
    const welcome = useStore(s => s.welcome);

    // The page on view trails the address while the next one is drawn, so a
    // move swaps whole screens (hooks/useShownLocation.ts).
    const shown = useShownLocation();

    // Keep the store's nav state (view / project / workspaceView / selectedNode)
    // in lockstep with the URL — the URL is the source of truth — as it is SHOWN.
    useRouterStoreSync(shown);

    // A desktop install stops itself when its last window closes; this is the
    // window saying it is still here. A no-op everywhere else.
    useDesktop();

    // An update the server's automatic check finds after the page loaded.
    useUpdateStatusRefresh(authChecked && (!authEnabled || authenticated));

    // Sync with an account: its state, read for the Settings section, the
    // window's focus told to the computer, and the screens read again when a
    // round brought changes (hooks/useSyncState.ts). Past the lock screen only.
    useSyncWatch(authChecked && (!authEnabled || authenticated));

    useEffect(() => {
        // A 401 on any protected request flips us to the locked screen.
        setAuthRequiredHandler(lockApp);
        (async () => {
            await loadAuth();
            const s = useStore.getState();
            // Only fetch app data if we're already through the gate (or there is none);
            // otherwise the login action loads it after a successful unlock.
            if (!s.authEnabled || s.authenticated) {
                loadSettings();
                loadProjects();
                useStore.getState().loadSearchProviders();
                // Identity + the last update verdict. Both are local reads; the
                // automatic check that produces the verdict runs on the server
                // and only when the learner turned it on.
                useStore.getState().loadVersion();
            }
        })();
        return () => setAuthRequiredHandler(null);
    }, []);

    // Once the first screen is up, the other screens' code is fetched in the
    // background, so opening one for the first time draws it at once rather
    // than a blank page while its module arrives (it took 300 ms on loopback).
    // Not before: the first screen's own code and its answers go first.
    const inApp = authChecked && (!authEnabled || authenticated)
        && (welcome === 'done' || (welcome === 'needed' && arrivedByCourseLink()));
    // The welcome ends on Courses, so that one is fetched while it is read.
    const inWelcome = !inApp && authChecked && (!authEnabled || authenticated) && welcome === 'needed';
    useCountOpenings(inApp || inWelcome);
    useEffect(() => {
        if (!inApp && !inWelcome) return;
        const preload = () => {
            void preloadRouteChunk(k("Courses Grid"), importProjectsGrid);
            if (!inApp) return;
            // Markdown, KaTeX and the cards: a first lesson finds them here.
            void preloadOverlays().then(preloadCourseOverlays);
            void preloadRouteChunk(k("Workspace"), importWorkspace);
            void preloadRouteChunk(k("Settings"), importSettings);
            void preloadRouteChunk(k("Atlas"), importAtlas);
            // The plan dialog, opened from Today's checklist as well.
            void preloadScheduleModal();
        };
        let callOff = () => { };
        const start = () => { callOff = afterReads(preload); };
        if (typeof window.requestIdleCallback === 'function') {
            const id = window.requestIdleCallback(start, { timeout: 2000 });
            return () => { window.cancelIdleCallback(id); callOff(); };
        }
        const id = window.setTimeout(start, 1000);
        return () => { window.clearTimeout(id); callOff(); };
    }, [inApp, inWelcome]);
    // Someone who opened a course link came for that course: the welcome, which
    // is about making courses with a model, waits for their next visit.
    const welcomeWaits = welcome === 'needed' && arrivedByCourseLink();
    // A course link the app was opened with is offered on Projects, where the
    // New course dialog lives; it waits through a lock screen.
    const appShown = authChecked && (!authEnabled || authenticated) && (welcome === 'done' || welcomeWaits) && !isOpenRouterReturn() && !isSyncConnectPage();
    // On the entry's key, not the path: the welcome's last step navigates
    // as it ends, and the two can land in one render with the path
    // back where it was, which would not run this again. A link opened in this
    // tab later changes neither, so it counts too.
    const { pathname, key: entry } = useLocation();
    const navigate = useAppNavigate();

    // Ctrl/⌘+S saves what is being typed, never the page: the window is a
    // browser window, whose answer is "Save page as" HTML. Here, so the welcome
    // and the lock screen have it too; in the capture phase, ahead of any
    // surface that stops a key from bubbling.
    useEffect(() => {
        const onSave = (e: KeyboardEvent) => {
            if (!isSaveShortcut(e)) return;
            e.preventDefault();
            if (e.isComposing) return;
            if (!e.repeat) saveFocusedField();
        };
        window.addEventListener('keydown', onSave, true);
        return () => window.removeEventListener('keydown', onSave, true);
    }, []);
    const [linksOpened, setLinksOpened] = useState(0);
    useEffect(() => onOpenedCourseLink(() => setLinksOpened(n => n + 1)), []);
    useEffect(() => {
        if (appShown && pathname !== '/projects' && openedCourseLink() !== null) navigate('/projects', { replace: true });
    }, [appShown, pathname, entry, linksOpened, navigate]);

    // Avoid flashing the app before we know whether a login is required.
    if (!authChecked) return null;
    if (authEnabled && !authenticated) return <AuthGate />;
    // Back from openrouter.ai with a code — before anything else, whichever
    // screen started it (utils/openRouterConnect.ts).
    if (isOpenRouterReturn()) return <RouteChunk name={k("Connect OpenRouter")} load={importOpenRouterReturn} />;
    // A computer connecting to this library opened its page here: it is about
    // that computer, whatever this library's own welcome still has to ask.
    if (isSyncConnectPage()) return <><RouteChunk name={k("Connect this computer")} load={importSyncConnectPage} /><PasswordAgainDialog /></>;
    // A new library is set up before the app is shown; until the settings say
    // which it is, nothing is drawn rather than the wrong one (store `welcome`).
    if (welcome === 'unknown') return null;
    // The welcome connects a model too, so the password dialog rides along.
    if (welcome === 'needed' && !welcomeWaits) return <><RouteChunk name={k("Welcome")} load={importWelcome} /><PasswordAgainDialog /><ModelPermissionHost /></>;

    const workspace = (
        <RouteChunk name="Workspace" load={importWorkspace} fallback={workspaceFallback} />
    );

    return (
        <ErrorBoundary componentName="Application">
            <UpdatePrompt />
            <PasswordAgainDialog />
            <ModelPermissionHost />
            <Layout>
                <Suspense fallback={<RouteFallback />}>
                    <Routes location={shown}>
                        <Route path="/" element={
                            <ErrorBoundary componentName="Feed">
                                <FeedScreen />
                            </ErrorBoundary>
                        } />
                        <Route path="/projects" element={
                            <RouteChunk name={k("Courses Grid")} load={importProjectsGrid} />
                        } />
                        {/* The Schedule screen is now each course's plan panel
                            (its card's menu), and the library Calendar is gone with
                            the courses' own; an old link or bookmark lands there. */}
                        <Route path="/schedule" element={<Navigate to="/projects" replace />} />
                        <Route path="/calendar" element={<Navigate to="/projects" replace />} />
                        <Route path="/atlas" element={
                            <RouteChunk name={k("Atlas")} load={importAtlas} />
                        } />
                        <Route path="/settings" element={
                            <RouteChunk name={k("Settings")} load={importSettings} />
                        } />
                        <Route path="/teacher" element={
                            <RouteChunk name={k("Screen teacher")} load={importTeacher} />
                        } />
                        <Route path="/review" element={
                            <RouteChunk name={k("Review")} load={importReview} />
                        } />
                        <Route path="/project/:projectId/timeline/:nodeId?" element={<RetiredCourseView />} />
                        <Route path="/project/:projectId/calendar/:nodeId?" element={<RetiredCourseView />} />
                        <Route path="/project/:projectId" element={workspace} />
                        <Route path="/project/:projectId/:view" element={workspace} />
                        <Route path="/project/:projectId/:view/:nodeId" element={workspace} />
                        <Route path="*" element={<Navigate to="/" replace />} />
                    </Routes>
                </Suspense>
            </Layout>
        </ErrorBoundary>
    );
}
