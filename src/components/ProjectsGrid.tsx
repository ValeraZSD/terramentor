// src/components/ProjectsGrid.tsx
// The Projects page: every project as a card, in Active, Completed and Archived
// sections, reordered and moved between sections by dragging. Each card carries
// its dates and pace (schedule/ProjectDates.tsx), which is all the Schedule
// screen held that this one did not, so that screen is gone. Every course is
// on the one grid, whatever its size or shape: one with no phases, one made
// from a link while its topics are written, and one in phases alike. Every
// course started from this page, created or imported, starts in
// NewProjectModal (the assistant makes short courses of its own, through
// api.createShortCourse); an AI creation, once started, lives in
// creation/creationRuns.ts.
import {
    useState,
    useEffect,
    useEffectEvent,
    useCallback,
    useRef,
    type CSSProperties,
} from 'react';
import {
    DndContext,
    DragEndEvent,
    DragStartEvent,
    DragOverlay,
    closestCorners,
    MouseSensor,
    TouchSensor,
    useSensor,
    useSensors,
    MeasuringStrategy,
} from '@dnd-kit/core';
import {
    SortableContext,
    rectSortingStrategy,
} from '@dnd-kit/sortable';
import { useLocation } from 'react-router-dom';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { useStore } from '../store';
import ProjectCard from './ProjectCard';
import NewProjectModal from './NewProjectModal';
import CourseLinkPage, { forgetOpenedFile, readLinkedCourse, readOpenedFile, type LinkedCourse } from './CourseLinkPage';
import { CourseLinkError } from '../utils/courseLink';
import { useCourseFileImport } from '../hooks/useCourseFileImport';
import { Plus } from 'lucide-react';
import { Button } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';
import { RecordCard } from './projects/RecordCard';
import { COMPACT_GRID } from './projects/CompactCard';
import { Project, ScheduleOverviewRow } from '../types';
import { api } from '../api';
import { usePointerVerb } from '../utils/platform';
import { useTranslation } from 'react-i18next';
import { useServerDown } from '../hooks/useServerDown';
import { LoadFailedPage } from './LoadFailed';
import { useDragA11y, useDragKeyboard, useMovedSay, projectName } from '../hooks/useDragA11y';
import { takeDraft, type CreationInput } from './creation/creationRuns';
import { forgetOpenedCourseLink, onOpenedCourseLink, openedCourseLink, openedFileToken } from '../utils/openedCourseLink';

import { projectOrderAfterDrop, type ProjectStatusValue } from '../utils/dragOrder';
import { endDropFlash, endDropFlashIf, flashAfterDrop } from '../utils/dropFlash';

/**
 * The card grid. `auto-fill` with a floor, never a viewport breakpoint: the
 * layout follows the room the page actually has.
 *
 * The floor is 21.25rem (340px), so a card's DATE EDITOR, two columns, keeps
 * each column at ~145px: 40px of padding and 2 of border leave 298, an 8px gap
 * between. That is well above the 108px below which a native date field clips
 * its own year, and wide enough for Remove schedule under the start. `min(100%,
 * …)` lets a phone narrower than that have one full-width column.
 *
 * The cards of one row stretch to its tallest (the grid's default); with the
 * dates and the footer pinned to the bottom (`mt-auto`), each row stays level.
 * Rows are not all made as tall as the tallest card on the page: a course
 * still being written has no description or dates, and on a phone's single
 * column it would be a tall empty box.
 */
const GRID = 'grid gap-6 [grid-template-columns:repeat(auto-fill,minmax(min(100%,21.25rem),1fr))]';

/**
 * How wide the page's column may be with `cards` courses on Active: one
 * card at the reading width of Today (42rem, `max-w-2xl`), two cards side by
 * side (23rem each), or the full 72rem (`max-w-6xl`, three columns). The
 * column is centred, and its heading and switch share its edges, so a small
 * library is never a card pinned to the left with an empty half beside it.
 * Counted on Active alone, so the switch does not move under the pointer when
 * Finished or Archived is opened.
 */
function columnWidth(cards: number): string {
    return `${columnRem(cards)}rem`;
}
function columnRem(cards: number): number {
    if (cards >= 3) return 72;
    if (cards === 2) return 47.5;
    return 42;
}
/** The canvas veils half the column either side of the middle (`--lane`, index.css). */
function laneStyle(cards: number): CSSProperties {
    return { '--lane': `${columnRem(cards) / 2}rem` } as CSSProperties;
}

/** Which of the page's three views is open: `?show=` in the URL, Active by default. */
type Show = 'active' | 'finished' | 'archived';
const showFrom = (search: string): Show => {
    const v = new URLSearchParams(search).get('show');
    return v === 'finished' || v === 'archived' ? v : 'active';
};

// --------------
// MAIN COMPONENT
// --------------

export default function ProjectsGrid() {
    const { t } = useTranslation();
    const serverDown = useServerDown();
    const pointerVerb = usePointerVerb();
    const projects = useStore(s => s.projects);
    const projectsLoaded = useStore(s => s.projectsLoaded);
    const projectsLoadError = useStore(s => s.projectsLoadError);
    const setProjects = useStore(s => s.setProjects);
    const loadProjects = useStore(s => s.loadProjects);
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);
    const aiTasks = useStore(s => s.aiTasks);

    const [showCreate, setShowCreate] = useState(false);
    const [draft, setDraft] = useState<CreationInput | null>(null);
    // Opened by Today's "Create a course": straight to the form.
    const [toForm, setToForm] = useState(false);
    // A course link the app was opened with shows its course on a page of its
    // own (`linkPage`, `course` null while it is read). A link that cannot be
    // read opens the dialog on Import instead (`courseLink`), with the link in
    // its field, so the field says what is wrong with it.
    const [linkPage, setLinkPage] = useState<{ link: string; course: LinkedCourse | null } | null>(null);
    const pageLink = useRef<string | null>(null);
    const [courseLink, setCourseLink] = useState<string | null>(null);
    const { importing, importFile } = useCourseFileImport();
    const openProject = useStore(s => s.openProject);
    const openCourseUpdate = useStore(s => s.openCourseUpdate);
    const [activeProject, setActiveProject] = useState<Project | null>(null);

    // Each project's pace, open topics and topic extent (`calculatePace` and
    // two grouped counts, server-side). The dates themselves are the project's
    // own, so a failed load costs the pace pills and nothing else: no toast for
    // a verdict the cards simply do not show. Re-read whenever a project's
    // window, status or progress changes (every write path reloads the list),
    // and after the strip writes: a reschedule inside the same window changes
    // none of those fields. Only the LATEST request may land, and the key is
    // sorted by id so a drag (a new order, the same projects) asks nothing.
    const [schedule, setSchedule] = useState<Map<number, ScheduleOverviewRow>>(() => new Map());
    const scheduleSeq = useRef(0);
    const loadSchedule = useCallback(async () => {
        const seq = ++scheduleSeq.current;
        try {
            const data = await api.getScheduleOverview();
            if (seq === scheduleSeq.current) setSchedule(new Map(data.projects.map(r => [r.id, r])));
        } catch { /* the cards keep their dates; the pills wait for the next load */ }
    }, []);
    const scheduleKey = [...projects].sort((a, b) => a.id - b.id)
        .map(p => `${p.id}:${p.status}:${p.start_date}:${p.deadline}:${p.deadline_fixed}:${p.completed_topic_count}:${p.progress_fraction}`)
        .join(',');
    useEffect(() => { void loadSchedule(); }, [loadSchedule, scheduleKey]);

    // A course made from a link or a file is written by a `short_course` task:
    // when that task moves (queued, running, done, failed), its card's state
    // and topics change, so the list is read again.
    const shortTaskKey = aiTasks.filter(task => task.kind === 'short_course').map(task => `${task.id}:${task.status}`).join(',');
    useEffect(() => {
        if (!shortTaskKey) return;
        void loadProjects({ silent: true });
    }, [shortTaskKey, loadProjects]);
    const recordChanged = useCallback(() => { void loadProjects({ silent: true }); }, [loadProjects]);

    const sensors = useSensors(
        // Desktop: start dragging as soon as the mouse moves a little.
        useSensor(MouseSensor, { activationConstraint: { distance: 10 } }),
        // Touch: require a short press-and-hold before a drag begins, so a normal
        // swipe scrolls the page and only a deliberate long-press reorders a card.
        useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
        useDragKeyboard(),
    );
    const dragA11y = useDragA11y(projectName, { positions: true });
    const sayMoved = useMovedSay();

    // "Create your first project" (the welcome's last step) and the Getting
    // started card's "New course" arrive asking for the creation dialog, not
    // the list it sits behind. The request is cleared as it is taken, so Back
    // and a reload show the list.
    const location = useLocation();
    const navigate = useAppNavigate();
    // The same request carries a run's "Back": a creation that failed before it
    // made a project hands the form back with what was typed in it.
    useEffect(() => {
        const request = location.state as { create?: boolean; form?: boolean } | null;
        if (request?.create !== true) return;
        setToForm(request.form === true);
        const taken = takeDraft();
        if (taken) setDraft(taken);
        setShowCreate(true);
        navigate(location.pathname, { replace: true, state: null });
    }, [location.state, location.pathname, navigate]);

    // A file opened while the list shows is offered with this render's words and
    // import, not those of the render that subscribed.
    const offerFileNow = useEffectEvent((token: string, link: string) => offerFile(token, link));
    // Read, not spent: if this page is left before the course page closes (the
    // welcome's last step moves on), the app comes back here and offers it again.
    // A link opened in this tab while the list shows offers itself the same way.
    useEffect(() => {
        const offer = () => {
            const link = openedCourseLink();
            if (!link) return;
            pageLink.current = link;
            setShowCreate(false);
            setDraft(null);
            setToForm(false);
            setCourseLink(null);
            setLinkPage({ link, course: null });
            const token = openedFileToken(link);
            if (token) {
                offerFileNow(token, link);
                return;
            }
            readLinkedCourse(link).then(
                course => { if (pageLink.current === link) setLinkPage({ link, course }); },
                () => {
                    if (pageLink.current !== link) return;
                    pageLink.current = null;
                    setLinkPage(null);
                    setCourseLink(link);
                    setShowCreate(true);
                },
            );
        };
        offer();
        return onOpenedCourseLink(offer);
    }, []);

    const closeLinkPage = () => {
        const token = openedFileToken(pageLink.current);
        if (token) forgetOpenedFile(token);
        pageLink.current = null;
        setLinkPage(null);
        forgetOpenedCourseLink();
    };
    // A course file the desktop app was asked to open: one course shows on the
    // same page as a link's; a whole library is asked about first. Nothing is
    // added until a press. A file that cannot be read says why and is let go:
    // there is no field to correct it in, as there is for a link.
    const fileProblem = (e: unknown): string => {
        if (!(e instanceof CourseLinkError)) return e instanceof Error ? e.message : String(e);
        if (e.problem === 'too-large') return t("This course is too large to open.");
        if (e.problem === 'unsupported') return t("This browser cannot read course files. Update it, then open the file again.");
        if (e.problem === 'not-a-course') return t("This file holds no course.");
        return t("This file is damaged, or not a course file.");
    };
    const offerFile = (token: string, link: string) => {
        readOpenedFile(token).then(
            async read => {
                if (pageLink.current !== link) return;
                if (!('library' in read)) { setLinkPage({ link, course: read }); return; }
                closeLinkPage();
                const add = await showConfirm({
                    title: t("Add the courses in this file?"),
                    message: t("It holds a whole library of {{count}} courses. Each is added as a course of its own.", { count: read.library }),
                    confirmLabel: t("Add"),
                });
                if (add) void importFile(read.file, () => {});
            },
            e => {
                if (pageLink.current !== link) return;
                closeLinkPage();
                addToast('error', t("Cannot open this file"), fileProblem(e));
            },
        );
    };
    const actOnLink = () => {
        const course = linkPage?.course;
        if (!course || importing) return;
        const have = course.have;
        // The import ends later: if another link was opened meanwhile, its page
        // stays and its link is kept, rather than spent unseen.
        const link = linkPage.link;
        if (have === 'new') void importFile(course.file, () => { if (pageLink.current === link) closeLinkPage(); });
        else if ('projectId' in have) { closeLinkPage(); openProject(have.projectId); }
        else { closeLinkPage(); openCourseUpdate(course.file, have); }
    };

    const closeCreate = () => {
        setShowCreate(false);
        setDraft(null);
        setToForm(false);
        if (courseLink) forgetOpenedCourseLink();
        setCourseLink(null);
    };

    // Project Grid Drag

    const statusOf = (id: number, list: Project[]): ProjectStatusValue =>
        (list.find(p => p.id === id)?.status ?? 'active') as ProjectStatusValue;

    const handleDragStart = (event: DragStartEvent) => {
        const project = projects.find(p => p.id === event.active.id);
        setActiveProject(project || null);
        endDropFlash(`project:${event.active.id}`);
    };

    // All reordering / cross-section moves are resolved once, on drop. (Moving a
    // card between SortableContexts live in onDragOver remounts it every pointer
    // move and loops dnd-kit's rect measurement — so we don't do that.) The drop
    // target is either another card or an empty section's drop-zone
    // ("status:<name>"); where that puts the card is `projectOrderAfterDrop`.
    // closestCorners makes the card under the pointer win over its containing
    // section, so drops land where you point.
    const handleDragEnd = async (event: DragEndEvent) => {
        setActiveProject(null);
        const { active, over } = event;
        if (!over) return;

        const draggedId = active.id as number;
        const sourceStatus = statusOf(draggedId, projects);
        const newOrder = projectOrderAfterDrop(projects, draggedId, over.id);
        if (!newOrder) return;
        const targetStatus = statusOf(draggedId, newOrder);

        setProjects(newOrder);
        // Now, not when the overlay lands: the overlay carries the ring on its
        // way home and the card, hidden until it lands, carries the same one on.
        const flash = flashAfterDrop(`project:${draggedId}`);
        try {
            if (sourceStatus !== targetStatus) {
                await api.updateProject(draggedId, { status: targetStatus });
            }
            await api.reorderProjects(newOrder.map(p => p.id));
        } catch (e: any) {
            // This drop's flash only: the card may have been dropped again since.
            endDropFlashIf(`project:${draggedId}`, flash);
            await loadProjects();
            addToast('error', t("Failed to move project"), e.message);
        }
    };

    // The menu's Move earlier / Move later: the two cards trade places in the
    // one stored order, the same write a drag ends in.
    const swapProjects = async (id: number, otherId: number) => {
        const a = projects.findIndex(p => p.id === id);
        const b = projects.findIndex(p => p.id === otherId);
        if (a < 0 || b < 0) return;
        const newOrder = [...projects];
        [newOrder[a], newOrder[b]] = [newOrder[b], newOrder[a]];
        setProjects(newOrder);
        // Its place among the active cards, the list the menu moves it in.
        const shown = activeProjects.map(p => p.id);
        sayMoved(projects[a].name, shown.indexOf(otherId) + 1, shown.length);
        const flash = flashAfterDrop(`project:${id}`);
        try {
            await api.reorderProjects(newOrder.map(p => p.id));
        } catch (e: any) {
            endDropFlashIf(`project:${id}`, flash);
            await loadProjects();
            addToast('error', t("Failed to move project"), e.message);
        }
    };

    // Group projects for display: active (reorderable) on top, then completed &
    // archived below their own dividers.
    // The learner's own order is the only order: a "Sort: Deadline" control
    // was built and taken out, since every card already shows its own dates.

    // Three views of one library. Active is what is being studied; Finished
    // and Archived hold the rest as small cards, newest first, one press away
    // with their counts always on the switch, so a course that left Active is
    // never "gone". Finding a course by name is the
    // top bar's search, which covers every view: no second field here.
    // A first library has nothing finished or put away: no switch to explain.
    // Without the switch the page is Active whatever the address says, so the
    // last record leaving Finished never strands the learner on an empty view.
    const hasRecords = projects.some(p => p.status === 'completed' || p.status === 'archived');
    const show: Show = hasRecords ? showFrom(location.search) : 'active';
    const setShow = (next: Show) => navigate(next === 'active' ? '/projects' : `/projects?show=${next}`, { replace: true });
    // ...and the address follows, so a record made later (another course
    // archived) does not bring back the view that emptied and jump the page.
    // A library still loading has no projects yet: its address is left alone.
    const staleShow = !hasRecords && projects.length > 0 && showFrom(location.search) !== 'active';
    useEffect(() => {
        if (staleShow) navigate('/projects', { replace: true });
    }, [staleShow, navigate]);
    const isActive = (p: Project) => (p.status ?? 'active') === 'active';

    const activeProjects = projects.filter(isActive);
    const recent = (a: Project, b: Project) => (b.last_done_at ?? '').localeCompare(a.last_done_at ?? '') || b.id - a.id;
    const finishedProjects = projects.filter(p => p.status === 'completed').sort(recent);
    const archivedProjects = projects.filter(p => p.status === 'archived')
        .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? '') || b.id - a.id);
    const counts: Record<Show, number> = {
        active: activeProjects.length,
        finished: finishedProjects.length,
        archived: archivedProjects.length,
    };

    // ------
    // RENDER
    // ------

    // No list has come yet and the last load failed (or the computer is gone).
    // The list is unknown, not empty, so the page says what became of it (and
    // loads it by itself once the computer answers, in the store) rather than
    // looking like an empty library; at the spot every page puts it, with no
    // heading, subtitle or New course over cards that are not there.
    const unloaded = !projectsLoaded && (serverDown || projectsLoadError != null);
    if (unloaded) {
        return <LoadFailedPage title={t("Couldn't load your courses")} waiting={t("Waiting for your courses")} error={projectsLoadError} onRetry={() => loadProjects()} />;
    }
    return (
        <>
            {/* The classes are the widest column and its veil; a smaller library
                narrows both together (columnWidth). */}
            <div className="h-full overflow-auto px-4 py-6 sm:p-8 page-canvas [--lane:36rem]" style={laneStyle(activeProjects.length)} data-page-canvas="">
                <div className="mx-auto max-w-6xl" style={{ maxWidth: columnWidth(activeProjects.length) }} data-page-column="">
                    <div className="flex items-center justify-between gap-4 mb-8">
                        <div>
                            <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                                {t("Your Projects")}
                            </h2>
                            {/* It said "Drag to reorder • Click to open" — a
                                mouse verb on a phone (there is no click and
                                the drag is a press-and-hold), and it named
                                the wrong action now that every card carries
                                Study. The sentence says what the card DOES,
                                with the verb the reader's own pointer uses
                                (`usePointerVerb`, the same hook the detail
                                panel's rename hint reads). */}
                            <p className="text-slate-500 dark:text-slate-400 mt-1">
                                {t("Study starts a course • {{pointerVerb}} a card to manage it", { pointerVerb: pointerVerb })}
                            </p>
                        </div>
                        {/* One line at every width: a button is a fixed height,
                            so a wrapped label is two lines pressed into 40px.
                            The heading beside it wraps instead. */}
                        <Button variant="primary" className="shrink-0 whitespace-nowrap" icon={<Plus className="w-4 h-4" aria-hidden="true" />} onClick={() => setShowCreate(true)}>
                            {t("New course")}
                        </Button>
                    </div>

                    {hasRecords && (
                        <div className="mb-8">
                            <SegmentedControl<Show>
                                label={t("Which courses")}
                                onPage
                                block="narrow"
                                value={show}
                                onChange={setShow}
                                options={(['active', 'finished', 'archived'] as const).map(v => ({
                                    value: v,
                                    label: (
                                        <span className="inline-flex items-baseline gap-1.5">
                                            {v === 'active' ? t("Active") : v === 'finished' ? t("Finished") : t("Archived")}
                                            <span className="tabular-nums text-slate-600 dark:text-slate-400">{counts[v]}</span>
                                        </span>
                                    ),
                                }))}
                            />
                        </div>
                    )}

                    {show === 'active' && (
                        <>
                            {/* Only Active is reordered by dragging: Finished and
                                Archived are in the order they ended. A course
                                changes view by its menu (Mark completed, Archive,
                                Move to active). */}
                            <DndContext
                                sensors={sensors}
                                accessibility={dragA11y}
                                collisionDetection={closestCorners}
                                measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
                                onDragStart={handleDragStart}
                                onDragEnd={handleDragEnd}
                            >
                                <SortableContext items={activeProjects.map(p => p.id)} strategy={rectSortingStrategy}>
                                    <div className={GRID} data-card-grid="">
                                        {activeProjects.map((project, i) => (
                                            <ProjectCard
                                                key={project.id}
                                                project={project}
                                                schedule={schedule.get(project.id)}
                                                onScheduleChanged={loadSchedule}
                                                onMove={{
                                                    up: i > 0 ? () => void swapProjects(project.id, activeProjects[i - 1].id) : undefined,
                                                    down: i < activeProjects.length - 1 ? () => void swapProjects(project.id, activeProjects[i + 1].id) : undefined,
                                                }}
                                            />
                                        ))}
                                    </div>
                                </SortableContext>
                                <DragOverlay>
                                    {/* Opaque, lifted by its shadow: at 80% the card
                                        under it read through (two titles over each
                                        other), and the landing ended on a step from 80%
                                        to the real card. */}
                                    {activeProject && (
                                        <div className="h-full rounded-2xl shadow-2xl">
                                            <ProjectCard project={activeProject} schedule={schedule.get(activeProject.id)} isDragOverlay />
                                        </div>
                                    )}
                                </DragOverlay>
                            </DndContext>

                            {projects.length > 0 && counts.active === 0 && (
                                <p className="py-12 text-center text-slate-500 dark:text-slate-400">
                                    {t("Nothing in progress. Start one with New course.")}
                                </p>
                            )}
                        </>
                    )}

                    {show !== 'active' && (() => {
                        const items = show === 'finished' ? finishedProjects : archivedProjects;
                        if (!items.length) {
                            return (
                                <p className="py-12 text-center text-slate-500 dark:text-slate-400">
                                    {show === 'finished' ? t("Nothing finished yet. A course you finish moves here.")
                                            : t("Nothing archived. A course you archive leaves Active and waits here.")}
                                </p>
                            );
                        }
                        return (
                            <div className={COMPACT_GRID}>
                                {items.map(p => <RecordCard key={p.id} project={p} onChanged={recordChanged} />)}
                            </div>
                        );
                    })()}

                    {/* With the computer unreachable the list is unknown, not empty: the
                        line under the header says so, and "No projects yet" would be false.
                        So it is before any load has brought the list back. */}
                    {projects.length === 0 && projectsLoaded && !serverDown && (
                        <div className="text-center py-16">
                            <p className="text-slate-500 dark:text-slate-400 text-lg">{t("No projects yet")}</p>
                            <p className="text-slate-500 dark:text-slate-400 mt-1">
                                {t("Create your first learning project to get started")}
                            </p>
                        </div>
                    )}
                </div>

                {/* Keyed on the link: one opened while the dialog shows starts it afresh on that link. */}
                <NewProjectModal key={courseLink ?? ''} isOpen={showCreate} draft={draft} courseLink={courseLink} toForm={toForm} onClose={closeCreate} />
                {linkPage && <CourseLinkPage course={linkPage.course} busy={importing} onAct={actOnLink} onClose={closeLinkPage} />}
            </div>
        </>
    );
}