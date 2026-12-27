import { useRef, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { useStore, WorkspaceView } from '../store';
import { useIsMobile } from '../hooks/useMediaQuery';
import Sidebar from './Sidebar';
import NodeTree from './NodeTree';
import DetailPanel from './DetailPanel';
import { TalkLineOverPage } from './talk/TalkLine';
import { TalkEdgeOverPage } from './talk/TalkWay';
import StudyDashboard from './StudyDashboard';
import DeckDashboard from './deck/DeckDashboard';
import VaultProjectView from './VaultProjectView';
import FeedScreen from './feed/FeedScreen';
import DeckStudy from './deck/DeckStudy';
import PaceIndicator from './PaceIndicator';
import { LABEL as VERDICT_LABEL, VerdictDot, dotOf } from './plan/verdict';
import MockExamView from './mockExam/MockExamView';
import PhotoPractice from './PhotoPractice';
import { LayoutGrid, CalendarDays, BarChart3, Library, Layers, Menu, BookOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cardsOrWaiting, countsInCards, treeIsOneRow } from '../utils/projectShape';
import { outlineShape } from '../utils/outlineShape';
import { taskStateKey } from '../utils/taskList';
import { isRtl, scrolledFromStart } from '../utils/direction';
import { useElementWidth } from '../hooks/useElementWidth';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { fitColumns, CENTER_MIN_REM, PANEL_MIN } from '../utils/workspaceFit';
import { scrollRailTo } from '../utils/scrollWithin';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { Button, IconButton } from './ui/Button';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useWordsFit } from '../hooks/useWordsFit';
import { rowName, type RowName } from '../i18n/rowNames';
import { FOCUS_RING } from './ui/vocabulary';

/** A view's name on the phone row: the word when the row shows words, the full
 *  name for a screen reader whenever the word is shorter or not drawn. */
function PhoneRowName({ name, shown, className }: { name: RowName; shown: boolean; className: string }) {
    if (!shown) return <span className="sr-only">{name.full ?? name.word}</span>;
    return (
        <>
            <span className={className} aria-hidden={name.contained || undefined}>{name.word}</span>
            {name.full && <span className="sr-only">{name.contained ? name.full : `, ${name.full}`}</span>}
        </>
    );
}

export default function Workspace() {
    const { t: tr, i18n } = useTranslation();
    const selectedNodeId = useStore(s => s.selectedNodeId);
    const detailPanelWidth = useStore(s => s.detailPanelWidth);
    const setDetailPanelWidth = useStore(s => s.setDetailPanelWidth);
    const workspaceView = useStore(s => s.workspaceView);
    const studyNodeId = useStore(s => s.studyNodeId);
    const setWorkspaceView = useStore(s => s.setWorkspaceView);
    const setShowScheduleModal = useStore(s => s.setShowScheduleModal);
    const currentProjectId = useStore(s => s.currentProjectId);
    const projects = useStore(s => s.projects);
    const dueFlashcardCount = useStore(s => s.dueFlashcardCount);

    // The Mastery Gate ("mastery check") modal is mounted in Layout, not here — the
    // learning feed opens it too, and the feed never enters a workspace.

    const resizing = useRef(false);
    // The rail scrolls, so the tab you are ON has to be brought into it —
    // arriving at Vault with the rail parked on Dashboard is the unreachable-tab
    // bug wearing a different hat (the global header rail does the same).
    const tabRailRef = useRef<HTMLDivElement | null>(null);


    const isMobile = useIsMobile();
    // A phone held upright: the course's views are one labelled row (below).
    const phoneNav = usePhoneNav();
    const [navDrawerOpen, setNavDrawerOpen] = useState(false);

    // STUDY IS A READING SURFACE, and it gets the home feed's shape: chrome at
    // the top, one centred column under it, nothing down the side. The nav tree
    // is the course's FILING — the thing the stream exists to save you from
    // walking topic by topic — and beside a lesson it costs the reading column
    // ~17rem of every screen while answering a question the reader is not
    // asking. The other views administer the course and are exactly where
    // the tree belongs; it is one tab away from here.
    const studyView = workspaceView === 'study';
    // The mock exam and the photo practice have no tab of their own: they open
    // from the Dashboard's tools, so the rail keeps saying Dashboard.
    const tabView: WorkspaceView = workspaceView === 'exam' || workspaceView === 'sight' ? 'dashboard' : workspaceView;
    // While a mock is answered, the tabs and the course tree step aside like
    // the app header (mockExam/ExamFrame): an exam screen holds the exam only.
    const examFocus = useStore(s => s.examFocus);

    // Close the nav drawer whenever a node is selected (the detail overlay takes
    // over) or when we leave mobile.
    useEffect(() => {
        setNavDrawerOpen(false);
    }, [selectedNodeId, isMobile]);

    // Open, the phone's nav drawer is a modal over a dimmed page: `Modal`'s
    // contract (focus in and back to the menu button, Tab kept inside,
    // Escape). Closed, it is still in the DOM, slid off screen — `inert`, so
    // Tab no longer walks through a tree nobody can see.
    const drawerRef = useRef<HTMLDivElement>(null);
    useDialogFocus(isMobile && !studyView && navDrawerOpen, drawerRef, { onEscape: () => setNavDrawerOpen(false) });

    const project = projects.find(p => p.id === currentProjectId);
    // A deck being written is read again as its task moves. The app takes one
    // away that no word reached, and another device can delete any course: a
    // page that was open on it leaves for the list, rather than offering to
    // study what is not there. Only one seen here: a course just made may open
    // before the list holds it.
    const loadProjects = useStore(s => s.loadProjects);
    const closeProject = useStore(s => s.closeProject);
    const deckTasks = useStore(s => taskStateKey(s.aiTasks.filter(task => task.projectId === currentProjectId), 'flashcards'));
    useEffect(() => { if (deckTasks) void loadProjects({ silent: true }); }, [deckTasks, loadProjects]);
    const seenProject = useRef<number | null>(null);
    useEffect(() => {
        if (project) seenProject.current = project.id;
        else if (currentProjectId != null && seenProject.current === currentProjectId) {
            seenProject.current = null;
            closeProject();
        }
    }, [project, currentProjectId, closeProject]);
    const hasSchedule = !!(project?.start_date && project?.deadline);
    const verdict = useStore(s => s.paceData?.verdict ?? null);
    // What this project HAS decides what it is shown — never where it came from.
    // A project with cards and nothing being taught gets the card page, because
    // a curriculum's questions have no useful answers for it (see
    // DeckDashboard); one with topics gets the ordinary dashboard, with the same
    // card panel inside it when it has cards too. `kind === 'deck'` used to
    // decide this permanently at import, which left one deck's 32 named
    // topics with no tree, no plan and no way to ask for one.
    // The rule is the Projects grid card's (`countsInCards`), not a copy of it.
    const cardsOnly = !!project && countsInCards({
        teaches: project.teaches, topics: project.topic_count, cards: cardsOrWaiting(project),
    });
    // A deck that is one part has nothing to navigate: its tree column would
    // list only the deck's own name. The column and the phone's menu button
    // go, and the deck page takes the room; its section row still opens that
    // one part (on the Deck tab). A deck with several parts, or a note, and
    // every course keep it. A boolean selector, so a tree write that keeps the
    // answer does not re-render the workspace.
    const oneRowTree = useStore(s => treeIsOneRow(s.tree, project?.node_count));
    // A course with no phases is one list of topics, which the Outline draws
    // whole: a Navigation column beside it would list the same titles again.
    // Such a course starts without dates, so Set Schedule is not urged on it.
    const shape = useStore(s => outlineShape(s.tree, project));
    const topicsOnly = shape === 'topics';
    // An Outline that draws topic rows gives one of them the screen's filled
    // Study button, so Set Schedule beside it is not filled too.
    const studyIsPrimary = shape !== 'phases' && workspaceView === 'tree';
    const nothingToNavigate = (cardsOnly && oneRowTree) || (topicsOnly && workspaceView === 'tree');

    // The columns are drawn in the room the row HAS, which is the window less a
    // docked assistant (and nothing at all of the window's own width): see
    // utils/workspaceFit. The stored widths stay the learner's choice.
    const rowRef = useRef<HTMLDivElement | null>(null);
    const panelRef = useRef<HTMLElement | null>(null);
    const room = useElementWidth(rowRef);
    const rootPx = useRootFontSize();
    const sidebarWidth = useStore(s => s.sidebarWidth);
    // "Larger text and buttons" gives the sidebar a floor in CSS (index.css,
    // `[data-course-sidebar]`): min(17.5rem, 30% of this row). Counted here
    // too, or the panel would be sized for a sidebar narrower than drawn.
    const largerUi = useStore(s => s.a11y.largerUi);
    const showSidebar = !isMobile && !studyView && !examFocus && !nothingToNavigate;
    const showPanel = !!selectedNodeId && !examFocus && !isMobile;
    const fit = fitColumns({
        room: isMobile ? 0 : room,
        sidebar: sidebarWidth,
        panel: detailPanelWidth,
        showSidebar,
        showPanel,
        centerMin: CENTER_MIN_REM * rootPx,
        sidebarMin: largerUi ? Math.ceil(Math.min(17.5 * rootPx, 0.3 * room)) : 0,
    });
    const panelMax = useRef(fit.panelMax);
    panelMax.current = fit.panelMax;

    const handleMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        resizing.current = true;
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
    }, []);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            // While the middle view is not drawn (the room narrowed mid-drag)
            // there is no width to trade: keep the one the drag had reached.
            if (!resizing.current || !panelRef.current || panelMax.current < PANEL_MIN) return;
            // The panel's far edge stays put: it ends where the row ends, which
            // is short of the window's edge while the assistant is docked.
            const r = panelRef.current.getBoundingClientRect();
            const wanted = isRtl() ? e.clientX - r.left : r.right - e.clientX;
            // What you drag is what you get: never wider than the room the
            // middle view leaves, so the stored width is the width you saw.
            setDetailPanelWidth(Math.max(PANEL_MIN, Math.min(Math.round(wanted), Math.floor(panelMax.current))));
        };

        const handleMouseUp = () => {
            resizing.current = false;
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        };

        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);

        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };
    }, [setDetailPanelWidth]);

    // The rail shows what this project HAS, not what the app can do. The
    // active tab is always kept, so a deep link never strands the learner on a
    // view with no way back to it.
    //
    // The plan has no tab: it is the verdict and "Open plan" at the end of this
    // row, on every tab. A Timeline and a Calendar tab drew it again with a day
    // for every topic, which stops being true on the first day missed; the
    // verdict speaks in weeks and does not.
    //
    // A card-only project names its first tab "Deck" rather than "Dashboard" —
    // it is not a summary of a plan, it is the cards — and drops the Outline
    // board, whose whole vocabulary (phases, items, "Add phase") belongs
    // to a project with topics. Its stages are reachable from the card page's
    // ladder, which is a better list of them than a grid of cards would be.
    //
    // STUDY COMES FIRST AND IS ALWAYS THERE. It is the only tab here that
    // teaches — the rest administer the course — so it may not be a view
    // without a tab: a course opened from the grid would land on a dashboard
    // of counts with no visible way to learn it, leaving a 14px ⋮ on a tree
    // row as the way in.
    const viewTabs = ([
        { key: 'study', nameKey: 'Study', label: tr("Study"), icon: BookOpen, when: true },
        { key: 'dashboard', nameKey: cardsOnly ? 'Deck' : 'Dashboard', label: cardsOnly ? tr("Deck") : tr("Dashboard"), icon: cardsOnly ? Layers : BarChart3, when: true },
        // Labelled "Outline"; the key and the URL segment stay `tree`, so links and stored state still work.
        { key: 'tree', nameKey: 'Outline', label: tr("Outline"), icon: LayoutGrid, when: !cardsOnly },
        { key: 'vault', nameKey: 'Vault', label: tr("Vault"), icon: Library, when: true },
    ] as { key: WorkspaceView; nameKey: string; label: string; icon: typeof LayoutGrid; when: boolean }[])
        .filter(t => t.when || workspaceView === t.key);

    useEffect(() => {
        // The rail alone: native scrollIntoView would also scroll the page.
        const rail = tabRailRef.current;
        scrollRailTo(rail?.querySelector<HTMLElement>(`[data-tab="${tabView}"]`), rail);
    }, [tabView]);

    // The pace pill's full form is shown only when it fits beside EVERY tab —
    // measured on this row, never guessed from the window. Every number the
    // decision reads is the same whichever form is on screen: the tabs' own
    // span, the row, the schedule button, and an invisible copy of the FULL
    // pill that is always laid out. The width is never remembered from the
    // last time the full form was showing: a resize delivered between the
    // swap to compact and the observer re-subscribing would record the
    // COMPACT pill as what the full one needs, the full form would "fit", and
    // the header would swap forms (and height) for as long as the window kept
    // that size; and once compact, a wider window would re-measure nothing.
    const barRef = useRef<HTMLDivElement | null>(null);
    const scheduleBtnRef = useRef<HTMLButtonElement | null>(null);
    const paceGhostRef = useRef<HTMLDivElement | null>(null);
    // null until the row is first measured.
    const [paceFull, setPaceFull] = useState<boolean | null>(null);
    // The Dashboard says the verdict itself, beside the next step
    // (`CourseStanding`); the row says it on the other views, and where a
    // topic's panel stands in the Dashboard's place.
    const dashboardSays = workspaceView === 'dashboard' && !cardsOnly && fit.center;
    const paceShown = paceFull === true && !dashboardSays;
    // Where the pill is not shown, a date that will be missed is a dot on the
    // plan button. A phone has no pill, whatever the wide row last measured.
    const dotVerdict = phoneNav || (!paceShown && !dashboardSays) ? dotOf(verdict) : null;
    const tabKeys = viewTabs.map(t => t.key).join();
    // On a phone the drawer serves a deck only: its sections are listed
    // nowhere else, while a course's topics are its Outline view.
    const noPhoneDrawer = phoneNav && !cardsOnly;
    const phoneDrawer = phoneNav && cardsOnly && !studyView && !nothingToNavigate;
    // The row's own names: shorter than the views' where a language needs it.
    const rowNames = viewTabs.map(t => rowName(i18n.language, t.nameKey, t.label));
    const planName = rowName(i18n.language, 'Plan', tr("Plan"));
    const rowGhostRef = useRef<HTMLDivElement | null>(null);
    const rowWords = useWordsFit(rowGhostRef, `${rowNames.map(n => n.word).join('|')}|${phoneDrawer}|${phoneNav && !examFocus}`);
    // A layout effect, so the first measure lands before the first paint and
    // no frame is drawn with the row's form still unknown (`paceFull` null).
    useLayoutEffect(() => {
        const bar = barRef.current, rail = tabRailRef.current, btn = scheduleBtnRef.current, ghost = paceGhostRef.current;
        if (!bar || !rail || !btn || !ghost) return;
        const fit = () => {
            // Laid-out tabs only: the menu button is `md:hidden`, and a hidden
            // box reports left = 0, which measured the rail from the screen edge.
            const items = Array.from(rail.children).filter(el => el.getBoundingClientRect().width > 0);
            if (items.length === 0) return;
            // The span the tabs cover, either way the row runs.
            const boxes = items.map(el => el.getBoundingClientRect());
            const tabs = Math.max(...boxes.map(b => b.right)) - Math.min(...boxes.map(b => b.left));
            const cs = getComputedStyle(bar);
            const room = bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (parseFloat(cs.columnGap) || 0);
            const pill = ghost.getBoundingClientRect().width;
            // The side group's own `gap-3` sits between the pill and the button.
            const need = (pill > 0 ? pill + 12 : 0) + btn.getBoundingClientRect().width;
            setPaceFull(tabs + need <= room);
        };
        fit();
        const ro = new ResizeObserver(fit);
        ro.observe(bar);
        ro.observe(btn);
        ro.observe(ghost);
        for (const item of Array.from(rail.children)) ro.observe(item);
        return () => ro.disconnect();
    }, [tabKeys]);

    // The rail scrolls, so SAY it does (the global header's device: `.rail-scroll`
    // hides the bar, `data-fade` fades the edge with more behind it). A visible
    // thin scrollbar did neither well: it added ~11px to the bar on exactly the
    // tabs where the rail overflowed, and a last tab sliced to "Хра" read as a
    // rendering fault rather than as more.
    const [railFade, setRailFade] = useState<'none' | 'start' | 'end' | 'both'>('none');
    useEffect(() => {
        const el = tabRailRef.current;
        if (!el) return;
        const measure = () => {
            const start = scrolledFromStart(el) > 4;
            const end = scrolledFromStart(el) + el.clientWidth < el.scrollWidth - 4;
            setRailFade(start && end ? 'both' : start ? 'start' : end ? 'end' : 'none');
        };
        measure();
        el.addEventListener('scroll', measure, { passive: true });
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        for (const item of Array.from(el.children)) ro.observe(item);
        return () => { el.removeEventListener('scroll', measure); ro.disconnect(); };
    }, [tabKeys]);

    return (
        <div className="h-full flex flex-col overflow-hidden">
            {/* A phone held upright: one row, every view with its word under
                its icon in equal cells, and the plan at the end after a rule
                (it opens a dialog, it is not a view). The words show when
                every one fits its cell whole, else the icons alone
                (`useWordsFit`), so the row never scrolls a view out of sight.
                The verdict is said on the Dashboard instead of in a pill here.
                The Outline view is the list of topics, so the drawer is drawn
                only for a deck, whose sections have no other list. */}
            {phoneNav && !examFocus && (
                <div className="relative flex items-stretch gap-1 px-2 py-1 border-b border-line bg-surface">
                    <div ref={rowGhostRef} aria-hidden="true" className="absolute inset-x-2 top-0 flex gap-1 overflow-hidden invisible pointer-events-none">
                        {phoneDrawer && <span className="w-11 shrink-0" />}
                        <span className="grid flex-1 gap-1" style={{ gridTemplateColumns: `repeat(${viewTabs.length}, minmax(0, 1fr))` }}>
                            {viewTabs.map((tab, i) => (
                                <span key={tab.key} className="min-w-0 px-0.5">
                                    <span data-word="" className="block text-center text-xs font-semibold leading-tight whitespace-nowrap">{rowNames[i].word}</span>
                                </span>
                            ))}
                        </span>
                        <span className="w-px" />
                        <span className="shrink-0 px-2 text-xs font-medium leading-tight whitespace-nowrap">{planName.word}</span>
                    </div>
                    {phoneDrawer && (
                        <IconButton
                            onClick={() => setNavDrawerOpen(true)}
                            className="self-center shrink-0"
                            label={tr("Open navigation")}
                            icon={<Menu className="w-5 h-5" />}
                        />
                    )}
                    <nav
                        aria-label={tr("Course views")}
                        className="grid flex-1 min-w-0 gap-1"
                        style={{ gridTemplateColumns: `repeat(${viewTabs.length}, minmax(0, 1fr))` }}
                    >
                        {viewTabs.map((tab, i) => {
                            const Icon = tab.icon;
                            const on = tabView === tab.key;
                            return (
                                <button
                                    key={tab.key}
                                    type="button"
                                    data-tab={tab.key}
                                    aria-current={on ? 'page' : undefined}
                                    onClick={() => setWorkspaceView(tab.key)}
                                    className={`flex min-w-0 flex-col items-center justify-center gap-0.5 min-h-12 px-0.5 py-1 rounded-lg transition-colors ${FOCUS_RING} ${on
                                        ? 'bg-accent/10 text-accent-fg'
                                        : 'text-secondary can-hover:hover:bg-fill'}`}
                                >
                                    <span className="relative flex">
                                        <Icon className="w-5 h-5" aria-hidden="true" />
                                        {tab.key === 'dashboard' && dueFlashcardCount > 0 && (
                                            <span className="absolute -top-1.5 start-3.5 px-1 py-0.5 leading-none text-3xs font-bold rounded-full bg-amber-600 text-on-accent">
                                                {dueFlashcardCount}
                                            </span>
                                        )}
                                    </span>
                                    <PhoneRowName name={rowNames[i]} shown={rowWords} className={`max-w-full text-center text-xs leading-tight whitespace-nowrap ${on ? 'font-semibold' : 'font-medium'}`} />
                                </button>
                            );
                        })}
                    </nav>
                    <span aria-hidden="true" className="my-2 border-s border-line" />
                    <button
                        type="button"
                        data-tab=""
                        onClick={() => setShowScheduleModal(true, currentProjectId)}
                        title={dotVerdict ? tr(VERDICT_LABEL[dotVerdict.band]) : undefined}
                        className={`flex min-w-11 shrink-0 flex-col items-center justify-center gap-0.5 min-h-12 px-2 py-1 rounded-lg text-secondary can-hover:hover:bg-fill ${FOCUS_RING}`}
                    >
                        <span className="relative flex">
                            <CalendarDays className="w-5 h-5" aria-hidden="true" />
                            {dotVerdict && <VerdictDot verdict={dotVerdict} />}
                        </span>
                        <PhoneRowName name={planName} shown={rowWords} className="text-center text-xs font-medium leading-tight whitespace-nowrap" />
                        {dotVerdict && <span className="sr-only">, {tr(VERDICT_LABEL[dotVerdict.band])}</span>}
                    </button>
                </div>
            )}
            {/* The view tabs and the pace pill share one row, and at a large UI
                scale they stop fitting: the right-hand group is `shrink-0`, so
                measured at 160% on a 375px phone it took 290 of 375px and left
                the tab rail an 81px window onto 496px of tabs — technically
                scrollable, in practice a third of one tab, with the last
                three tabs effectively gone. Navigation loses that
                argument to a status readout, always.

                So the row WRAPS instead of strangling the rail: the rail keeps
                a floor wide enough to be a navigation control (in `rem`, so it
                tracks the tab size the same scale is growing), and when the
                pace pill and schedule button no longer fit beside it they take
                a second line rather than taking the rail's width. Nothing
                changes at the default scale, where it all still fits on one
                row. */}
            <div ref={barRef} className={`relative ${examFocus || phoneNav ? 'hidden' : 'flex'} flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-line bg-surface`}>
                {/* The full pace pill's measure (see `fit` above): laid out
                    at its own width, never seen, and nothing in it focuses. */}
                <div ref={paceGhostRef} aria-hidden="true" className="invisible absolute start-0 top-0 w-max pointer-events-none">
                    <PaceIndicator full />
                </div>
                {/* The views are routes, so this is a `nav` and the tab you are on
                    is `aria-current="page"`: a tab pattern would owe arrow-key
                    behaviour and panels this rail does not have. */}
                <nav ref={tabRailRef} aria-label={tr("Course views")} data-fade={railFade} className="rail-scroll flex items-center gap-1 min-w-[9rem] flex-1 overflow-x-auto">
                    {!studyView && !nothingToNavigate && (
                        <IconButton
                            size="sm"
                            onClick={() => setNavDrawerOpen(true)}
                            className="md:hidden me-1"
                            label={tr("Open navigation")}
                            icon={<Menu className="w-5 h-5" />}
                        />
                    )}
                    {viewTabs.map(tab => {
                        const Icon = tab.icon;
                        const isDashboardTab = tab.key === 'dashboard';
                        return (
                            <button
                                key={tab.key}
                                data-tab={tab.key}
                                aria-current={tabView === tab.key ? 'page' : undefined}
                                onClick={() => setWorkspaceView(tab.key)}
                                className={`relative flex items-center gap-1.5 shrink-0 px-3 py-1.5 text-sm font-medium rounded-lg transition-colors ${tabView === tab.key
                                    ? 'bg-accent/10 text-accent-fg'
                                    : 'text-muted hover:bg-fill'
                                    }`}
                            >
                                <Icon className="w-4 h-4" />
                                {/* A phone used to get SIX UNLABELLED ICONS:
                                    the rail said neither where you are nor
                                    what anything does. Two labels always
                                    survive the narrow width — the tab you are
                                    ON, so the rail answers "where am I", and
                                    Study, so the one that teaches is never a
                                    glyph to be guessed at. The rest still
                                    collapse; the rail scrolls. Collapsed is
                                    `sr-only`, never `hidden`: `display: none`
                                    took the name away from a screen reader too,
                                    and four buttons were announced as nothing. */}
                                <span className={tab.key === 'study' || tabView === tab.key ? 'inline' : 'sr-only sm:not-sr-only'}>{tab.label}</span>
                                {/* Reviews OWED. This used to come from a query
                                    that treated every never-reviewed card as
                                    due — on the real 1,501-card import the badge
                                    read "1483", which is the whole deck, not a
                                    queue — so it was hidden on decks and wrong
                                    everywhere else. It counts one thing now
                                    (server/decks.js `reviewDue`), so every
                                    project may show it. */}
                                {isDashboardTab && dueFlashcardCount > 0 && (
                                    <span className={`ms-0.5 px-1.5 py-0.5 leading-none text-3xs font-bold rounded-full ${tabView === 'dashboard'
                                        ? 'bg-accent text-on-accent'
                                        : 'bg-amber-600 text-on-accent'
                                        }`}>
                                        {dueFlashcardCount}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </nav>

                <div className="flex items-center gap-3 shrink-0">
                    <PaceIndicator full={paceShown} />

                    <Button
                        ref={scheduleBtnRef}
                        size="sm"
                        onClick={() => setShowScheduleModal(true, currentProjectId)}
                        // Never the accent: the page's one primary is the next
                        // step (Start Studying), and a course can be studied
                        // without a date.
                        variant={hasSchedule || cardsOnly || topicsOnly || studyIsPrimary ? 'quiet' : 'neutral'}
                        icon={<CalendarDays className="w-4 h-4" aria-hidden="true" />}
                        className="relative shrink-0"
                        title={dotVerdict ? tr(VERDICT_LABEL[dotVerdict.band]) : undefined}
                    >
                        <span className="sr-only sm:not-sr-only">{hasSchedule ? tr("Open plan") : tr("Set Schedule")}</span>
                        {dotVerdict && <span className="sr-only">, {tr(VERDICT_LABEL[dotVerdict.band])}</span>}
                        {dotVerdict && <VerdictDot verdict={dotVerdict} />}
                    </Button>
                </div>
            </div>

            {/* Main content area */}
            <div ref={rowRef} className="flex-1 flex overflow-hidden">
                {/* Sidebar: inline on desktop, off-canvas drawer on mobile —
                    and absent on Study, during an exam, on a one-part deck and
                    on the Outline of a course with no phases
                    (`nothingToNavigate`) either way. On a
                    desktop too narrow for it beside a topic's panel it steps
                    aside until the panel closes. */}
                {showSidebar && fit.sidebar > 0 && <Sidebar width={fit.sidebar} maxWidth={fit.sidebarMax} />}

                {isMobile && !studyView && !examFocus && !nothingToNavigate && !noPhoneDrawer && (
                    <>
                        <div
                            className={`fixed inset-0 bg-scrim z-30 transition-opacity ${navDrawerOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                            onClick={() => setNavDrawerOpen(false)}
                            aria-hidden="true"
                        />
                        <div
                            ref={drawerRef}
                            tabIndex={-1}
                            inert={!navDrawerOpen}
                            {...(navDrawerOpen
                                ? { role: 'dialog', 'aria-modal': true, 'aria-label': tr("Navigation") }
                                : {})}
                            // The sidebar's own surface behind the strips it is
                            // padded clear of (status bar, home indicator, the
                            // left corners held sideways).
                            className={`fixed inset-y-0 start-0 z-40 w-[85vw] max-w-xs safe-pt-0 safe-pb-0 safe-ps-0 bg-surface outline-none transition-[transform,box-shadow] duration-300 ${navDrawerOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full rtl:translate-x-full'}`}
                        >
                            <Sidebar isDrawer />
                        </div>
                    </>
                )}

                {/* Center content based on view */}
                {/* Not drawn while a topic's panel needs its room: a sliver of
                    a dashboard helps nobody. Kept mounted, so its React state
                    (loaded data, open sections) survives; a scroll position
                    inside it does not, as with any display:none box. */}
                <div data-workspace-center="" className={`flex-1 ${fit.center ? 'flex' : 'hidden'} flex-col overflow-hidden bg-canvas min-w-0`}>
                    {workspaceView === 'dashboard' && (cardsOnly ? <DeckDashboard /> : <StudyDashboard />)}
                    {workspaceView === 'tree' && <NodeTree />}
                    {workspaceView === 'vault' && <VaultProjectView />}
                    {workspaceView === 'exam' && currentProjectId != null && <MockExamView key={currentProjectId} projectId={currentProjectId} />}
                    {workspaceView === 'sight' && currentProjectId != null && <PhotoPractice key={currentProjectId} projectId={currentProjectId} />}
                    {/* Study is the scoped stream — except for a project measured
                        in cards, where it is the review session (DeckStudy): a
                        deck has nothing to teach, so the stream would only hand
                        its cards over one at a time without the rating footer,
                        the keys or undo. */}
                    {workspaceView === 'study' && (cardsOnly && currentProjectId != null
                        ? <DeckStudy projectId={currentProjectId} nodeId={studyNodeId} />
                        : <FeedScreen studyNodeId={studyNodeId} studyProjectId={studyNodeId == null ? currentProjectId : null} />)}
                </div>

                {/* Detail panel: resizable aside on desktop, full-screen overlay on
                    mobile. The overlay no longer draws its own title + Close bar —
                    DetailPanel's header carries both on every platform, so the phone
                    doesn't spend 3rem of screen repeating the title. */}
                {selectedNodeId && !examFocus && (
                    isMobile ? (
                        // It ends above the task bar and the places, which stay
                        // in reach under it as on every page, and stacks over
                        // both, so a dialog opened in here covers them.
                        <div
                            className="fixed inset-0 z-[41] safe-p-0 flex flex-col bg-surface"
                            style={{ bottom: 'calc(var(--phone-nav-h, 0px) + var(--phone-task-h, 0px))', paddingBottom: 'max(0px, var(--safe-bottom) - var(--phone-nav-h, 0px) - var(--phone-task-h, 0px))' }}
                        >
                            <TalkLineOverPage />
                            <div className="min-h-0 flex-1"><DetailPanel /></div>
                            <TalkEdgeOverPage />
                        </div>
                    ) : (
                        <aside
                            ref={panelRef}
                            className={`bg-surface ${fit.center ? 'border-s border-line' : ''} flex flex-col shrink-0 overflow-hidden relative`}
                            style={{ width: fit.panel }}
                        >
                            {/* Only while there is width to trade with the
                                middle view: standing in its place, the panel
                                already has the whole room. */}
                            {fit.panelMax > PANEL_MIN && (
                                <div
                                    className="absolute top-0 start-0 w-1 h-full cursor-col-resize hover:bg-accent transition-colors z-10"
                                    onMouseDown={handleMouseDown}
                                />
                            )}
                            <DetailPanel />
                        </aside>
                    )
                )}
            </div>
        </div>
    );
}
