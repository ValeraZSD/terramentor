// src/components/ProjectsGrid.tsx
// The Projects page: every course as a small card (its name, how far along,
// Study), in three views, Active, Finished and Archived. Courses behind
// schedule are named once, in one line above the cards (projects/BehindLine);
// each course's dates and pace live in its plan. Active is put in order in a
// Reorder mode (projects/ReorderList), never by a handle on every card. Every
// course is on the one grid, whatever its size or shape: one with no phases,
// one made from a link while its topics are written, and one in phases. Every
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
    type ReactNode,
    type RefObject,
} from 'react';
import {
    DragEndEvent,
    DragStartEvent,
    MouseSensor,
    TouchSensor,
    useSensor,
    useSensors,
} from '@dnd-kit/core';
import { useLocation } from 'react-router-dom';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { useStore } from '../store';
import ProjectCard from './ProjectCard';
import NewProjectModal from './NewProjectModal';
import CourseLinkPage, { forgetOpenedFile, readLinkedCourse, readOpenedFile, type LinkedCourse } from './CourseLinkPage';
import { CourseLinkError } from '../utils/courseLink';
import { useCourseFileImport } from '../hooks/useCourseFileImport';
import { ArrowUpDown, Check, Plus } from 'lucide-react';
import { Button, IconButton } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';
import { cx } from './ui/vocabulary';
import { RecordCard } from './projects/RecordCard';
import { AwayCard } from './projects/AwayCard';
import { COMPACT_GRID, FEW_CARDS } from './projects/CompactCard';
import { BehindLine } from './projects/BehindLine';
import { NoRoomLine } from './projects/NoRoomLine';
import LivingWater from './welcome/LivingWater';
import ArrivingCourses from './feed/ArrivingCourses';
import { behindCourses } from './projects/behind';
import { ReorderList } from './projects/ReorderList';
import { Project, ScheduleOverviewRow } from '../types';
import { api } from '../api';
import { useTranslation } from 'react-i18next';
import { useServerDown } from '../hooks/useServerDown';
import { libraryNames, type KnownCourse } from '../offline/courses';
import { useCoursesOpen, useHeld } from '../offline/downloads';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useWordsFit } from '../hooks/useWordsFit';
import { LoadFailedPage } from './LoadFailed';
import { useDragA11y, useDragKeyboard, useMovedSay, projectName } from '../hooks/useDragA11y';
import { takeDraft, type CreationInput } from './creation/creationRuns';
import { forgetOpenedCourseLink, onOpenedCourseLink, openedCourseLink, openedFileToken } from '../utils/openedCourseLink';

import { projectOrderAfterDrop, type ProjectStatusValue } from '../utils/dragOrder';
import { taskStateKey } from '../utils/taskList';
import { useReloadWithTasks } from '../hooks/useReloadWithTasks';
import { endDropFlash, endDropFlashIf, flashAfterDrop } from '../utils/dropFlash';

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
const VIEWS = ['active', 'finished', 'archived'] as const;
const showFrom = (search: string): Show => {
    const v = new URLSearchParams(search).get('show');
    return v === 'finished' || v === 'archived' ? v : 'active';
};

// --------------
// MAIN COMPONENT
// --------------

/** The schedule's rows as last read, kept while another page is open. */
let lastSchedule: ReadonlyMap<number, ScheduleOverviewRow> = new Map();

export default function ProjectsGrid() {
    const { t } = useTranslation();
    const serverDown = useServerDown();
    const held = useHeld();
    const offline = useCoursesOpen() && serverDown;
    const phoneNav = usePhoneNav();
    const projects = useStore(s => s.projects);
    const projectsLoaded = useStore(s => s.projectsLoaded);
    const projectsLoadError = useStore(s => s.projectsLoadError);
    const setProjects = useStore(s => s.setProjects);
    const loadProjects = useStore(s => s.loadProjects);
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);
    const confirming = useStore(s => s.confirmDialog.isOpen);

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
    // Reorder mode: the active courses as rows with a handle and arrows, until Done.
    const [reordering, setReordering] = useState(false);

    // Each project's pace and topic extent (`calculatePace` and two grouped
    // counts, server-side), read for the one "behind schedule" line. A failed
    // load costs that line and nothing else: no toast for a verdict the page
    // simply does not show. Re-read whenever a project's window, status or
    // progress changes (every write path reloads the list), and when a plan
    // closes: a reschedule inside the same window changes none of those
    // fields. Only the LATEST request may land, and the key is sorted by id
    // so a new order of the same projects asks nothing.
    // It opens on the last answer, so coming back to the page does not push the
    // cards down when the line arrives.
    const [schedule, setSchedule] = useState(lastSchedule);
    const scheduleSeq = useRef(0);
    const loadSchedule = useCallback(async () => {
        const seq = ++scheduleSeq.current;
        try {
            const data = await api.getScheduleOverview();
            if (seq !== scheduleSeq.current) return;
            lastSchedule = new Map(data.projects.map(r => [r.id, r]));
            setSchedule(lastSchedule);
        } catch { /* the cards keep their dates; the pills wait for the next load */ }
    }, []);
    const scheduleKey = [...projects].sort((a, b) => a.id - b.id)
        .map(p => `${p.id}:${p.status}:${p.start_date}:${p.deadline}:${p.deadline_fixed}:${p.completed_topic_count}:${p.progress_fraction}`)
        .join(',');
    const planOpen = useStore(s => s.showScheduleModal);
    useEffect(() => { if (!planOpen) void loadSchedule(); }, [loadSchedule, scheduleKey, planOpen]);

    // A course made from a link or a file is written by a `short_course` task:
    // when that task moves (queued, running, done, failed), its card's state
    // and topics change, so the list is read again.
    useReloadWithTasks(useStore(s => taskStateKey(s.aiTasks, 'short_course')));
    // A deck the assistant's word list makes goes away again when no word
    // reaches it (server/wordListDeck.js), and has its cards when the task ends.
    useReloadWithTasks(useStore(s => taskStateKey(s.aiTasks, 'flashcards')));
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

    // The Getting started card's "New course" and the assistant's and the
    // Atlas's arrive asking for the creation dialog, not the list it sits
    // behind. The request is cleared as it is taken, so Back
    // and a reload show the list.
    const location = useLocation();
    const navigate = useAppNavigate();
    // The form with what a creation that made no project still holds, if one does.
    const openCreate = useCallback(() => {
        const taken = takeDraft();
        if (taken) setDraft(taken);
        setShowCreate(true);
    }, []);
    // The same request carries a run's "Back": a creation that failed before it
    // made a project hands the form back with what was typed in it.
    useEffect(() => {
        const request = location.state as { create?: boolean; form?: boolean } | null;
        if (request?.create !== true) return;
        setToForm(request.form === true);
        openCreate();
        navigate(location.pathname, { replace: true, state: null });
    }, [location.state, location.pathname, navigate, openCreate]);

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

    // Reorder mode's drag

    const statusOf = (id: number, list: Project[]): ProjectStatusValue =>
        (list.find(p => p.id === id)?.status ?? 'active') as ProjectStatusValue;

    // Picked up again while it still flashes: the class comes off for the drag,
    // or the next drop's request only shifts the running animation's delay.
    const handleDragStart = (event: DragStartEvent) => {
        endDropFlash(`project:${event.active.id}`);
    };

    // Resolved once, on drop, into the one stored order (`projectOrderAfterDrop`,
    // which keeps the order grouped active → completed → archived).
    const handleDragEnd = async (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over) return;

        const draggedId = active.id as number;
        const sourceStatus = statusOf(draggedId, projects);
        const newOrder = projectOrderAfterDrop(projects, draggedId, over.id);
        if (!newOrder) return;
        const targetStatus = statusOf(draggedId, newOrder);

        setProjects(newOrder);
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
            addToast('error', t("The course wasn't moved"), e.message);
        }
    };

    // Reorder mode's Move earlier / Move later: the two courses trade places in
    // the one stored order, the same write a drag ends in.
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
            addToast('error', t("The course wasn't moved"), e.message);
        }
    };

    // Group projects for display. The learner's own order is the only order:
    // a "Sort: Deadline" control was built and taken out (1 Nov 2026).

    // Three views of one library. Active is what is being studied; Finished
    // and Archived hold the rest as small cards, newest first, one press away
    // with their counts always on the switch, so a course that left Active is
    // never "gone". Finding a course by name is the
    // top bar's search, which covers every view: no second field here.
    // A first library has nothing finished or put away: no switch to explain.
    // Without the switch the page is Active whatever the address says, so the
    // last record leaving Finished never strands the learner on an empty view.
    // Without the computer only the courses kept on this device open. They come
    // first, and the others are named after them: a page opened without it knows
    // those by name alone.
    const named: readonly KnownCourse[] = offline ? libraryNames().filter(n => !projects.some(p => p.id === n.id)) : [];
    const isAway = (p: Project) => offline && !held.some(c => c.id === p.id);
    const hereFirst = (list: Project[]) => (offline ? [...list.filter(p => !isAway(p)), ...list.filter(isAway)] : list);
    const namedAs = (status: ProjectStatusValue) => named.filter(n => (n.status ?? 'active') === status);
    const hasRecords = [...projects, ...named].some(p => p.status === 'completed' || p.status === 'archived');
    const show: Show = hasRecords ? showFrom(location.search) : 'active';
    const setShow = (next: Show) => navigate(next === 'active' ? '/projects' : `/projects?show=${next}`, { replace: true, chosen: true });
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
    const byName: Record<Show, readonly KnownCourse[]> = { active: namedAs('active'), finished: namedAs('completed'), archived: namedAs('archived') };
    const counts: Record<Show, number> = {
        active: activeProjects.length + byName.active.length,
        finished: finishedProjects.length + byName.finished.length,
        archived: archivedProjects.length + byName.archived.length,
    };
    const awayCards = byName[show].map(n => <AwayCard key={n.id} course={n} />);
    const behind = behindCourses(activeProjects, schedule);
    // Reorder only where there is an order to change; a mode left on while
    // the list shrank to one (another device archived the rest) ends itself.
    // So does one without the computer, which holds the order: there the button
    // stays where it was, greyed like New course beside it.
    const canReorder = show === 'active' && counts.active >= 2;
    const inReorder = reordering && canReorder && !offline;

    // ------
    // RENDER
    // ------

    // Reorder and New course are one row, in that order, at every width: a
    // button alone in a row leaves the rest of it empty. On a PC they end the
    // heading's row. On a phone the top bar names the page, so there is no
    // heading to stand beside: they share a row of their own, half each, and a
    // pair of long names (a language, larger text) takes a line each. In
    // Reorder mode Done has the row to itself. With one course in Active there
    // is nothing to reorder: New course fills the row while there is only
    // Active, and once something is finished or archived it is "New" at the end
    // of the row of views, a plus alone where the word has no room, and in
    // words again where the views do not fit beside even that.
    const viewName: Record<Show, string> = { active: t("Active"), finished: t("Finished"), archived: t("Archived") };
    const inRowMay = phoneNav && hasRecords && counts.active === 1;
    const newWord = t("New", { context: 'course' });
    const plusGhost = useRef<HTMLDivElement | null>(null);
    const newGhost = useRef<HTMLDivElement | null>(null);
    const viewWords = VIEWS.map(v => `${viewName[v]} ${counts[v]}`).join('|');
    // No list has come yet and the last load failed (or the computer is gone).
    // Its counts can be known all the same, by the courses' names, so the row
    // is measured again when the page is drawn in place of that message.
    const unloaded = !projectsLoaded && (serverDown || projectsLoadError != null);
    const plusFits = useWordsFit(plusGhost, `${inRowMay && !unloaded}|${viewWords}`);
    const newFits = useWordsFit(newGhost, `${inRowMay && !unloaded}|${newWord}|${viewWords}`);
    const newCourse = !inRowMay || !plusFits ? 'words' : newFits ? 'new' : 'plus';
    const shared = phoneNav && 'grow basis-16 min-w-fit';
    // Nothing here yet: New course stands under the line that says so, and the
    // heading row holds none, so the page has one. Until the list has come it is
    // not known which, and the button keeps its place unseen.
    const empty = projects.length === 0 && projectsLoaded && !serverDown;
    const actions = newCourse === 'words' && !empty && (
        <div className={cx('flex flex-wrap gap-2', phoneNav ? 'mb-4' : 'ms-auto justify-end')}>
            {canReorder && (
                <Button
                    variant={inReorder ? 'primary' : 'neutral'}
                    block={phoneNav}
                    className={cx('whitespace-nowrap', shared)}
                    // A button that says what it does next, not a toggle:
                    // a pressed state on a name that changes reads
                    // "Done, pressed" to a screen reader.
                    data-reorder-toggle={inReorder ? 'on' : 'off'}
                    disabled={serverDown && !inReorder}
                    icon={inReorder ? <Check className="w-4 h-4" aria-hidden="true" /> : <ArrowUpDown className="w-4 h-4" aria-hidden="true" />}
                    onClick={() => setReordering(!inReorder)}
                >
                    {inReorder ? t("Done") : t("Reorder")}
                </Button>
            )}
            {/* Not while the order is being changed: Done is the one way on.
                One line at every width: a button is a fixed height, so a
                wrapped label is two lines pressed into 40px. Its place waits
                unseen until the list says whether it stands here and, on a
                phone, at which size: it never moves or shrinks before the
                learner's eyes. */}
            {!inReorder && (
                <Button variant="primary" disabled={serverDown} block={phoneNav} className={cx('whitespace-nowrap', shared, !projectsLoaded && !projects.length && 'invisible')} icon={<Plus className="w-4 h-4" aria-hidden="true" />} onClick={openCreate}>
                    {t("New course")}
                </Button>
            )}
        </div>
    );
    // The views on one line with the button after them, at their natural
    // widths and a hair of room for rounding: measured, never drawn.
    const viewsGhost = (ref: RefObject<HTMLDivElement | null>, end: ReactNode) => (
        <div ref={ref} aria-hidden="true" className="absolute inset-x-0 top-0 overflow-hidden invisible pointer-events-none">
            <div data-word="">
                <div className="flex w-max gap-2 text-sm font-medium whitespace-nowrap">
                    <div className="flex gap-0.5 ps-1 pe-1.5">
                        {VIEWS.map(v => <span key={v} className="flex gap-1.5 px-1.5">{viewName[v]}<span className="tabular-nums">{counts[v]}</span></span>)}
                    </div>
                    {end}
                </div>
            </div>
        </div>
    );

    // The list is unknown, not empty, so the page says what became of it (and
    // loads it by itself once the computer answers, in the store) rather than
    // looking like an empty library; at the spot every page puts it, with no
    // heading, subtitle or New course over cards that are not there.
    if (unloaded) {
        return <LoadFailedPage title={t("Couldn't load your courses")} waiting={t("Waiting for your courses")} error={projectsLoadError} onRetry={() => loadProjects()} />;
    }
    return (
        <>
            {/* The classes are the widest column and its veil; a smaller library
                narrows both together (columnWidth). */}
            <div className="h-full overflow-auto px-4 py-6 sm:p-8 page-canvas [--lane:36rem]" style={laneStyle(counts.active)} data-page-canvas="">
                <div className="mx-auto max-w-6xl" style={{ maxWidth: columnWidth(counts.active) }} data-page-column="">
                    {/* The heading is the page's name, the one the top bar
                        shows: a line under it that explained the cards ("Study
                        starts a course • Tap a card to manage it") told what
                        the labelled Study button and a pressable card already
                        say. */}
                    <div className={cx('flex flex-wrap items-center gap-x-4 gap-y-3', !phoneNav && 'mb-6')}>
                        {/* On a phone the top bar already names the page
                            (PhoneNavBar's places are at the bottom): the
                            heading stays for a screen reader only. */}
                        <h2 className="text-2xl font-bold text-slate-900 dark:text-white max-sm:sr-only">
                            {t("Your Courses")}
                        </h2>
                        {!phoneNav && actions}
                    </div>

                    {hasRecords && (
                        <div className={cx('relative flex items-start gap-2', phoneNav && actions ? 'mb-3' : 'mb-6')}>
                            {inRowMay && viewsGhost(plusGhost, <span className="w-11" />)}
                            {inRowMay && viewsGhost(newGhost, <span className="flex gap-1.5 px-3.5"><span className="w-4" />{newWord}</span>)}
                            {/* Its own block: the switch fills the line it stands in. */}
                            <div className="min-w-0 flex-1">
                                <SegmentedControl<Show>
                                    label={t("Which courses")}
                                    onPage
                                    block="narrow"
                                    value={show}
                                    onChange={next => { setReordering(false); setShow(next); }}
                                    options={VIEWS.map(v => ({
                                        value: v,
                                        label: (
                                            <span className="inline-flex items-baseline gap-1.5">
                                                {viewName[v]}
                                                <span className="tabular-nums text-slate-600 dark:text-slate-400">{counts[v]}</span>
                                            </span>
                                        ),
                                    }))}
                                />
                            </div>
                            {newCourse === 'new' ? (
                                <Button variant="primary" disabled={serverDown} className="shrink-0 whitespace-nowrap" aria-label={t("New course")} icon={<Plus className="w-4 h-4" aria-hidden="true" />} onClick={openCreate}>
                                    {newWord}
                                </Button>
                            ) : newCourse === 'plus' && (
                                <IconButton variant="primary" disabled={serverDown} label={t("New course")} icon={<Plus className="w-5 h-5" aria-hidden="true" />} onClick={openCreate} />
                            )}
                        </div>
                    )}

                    {phoneNav && actions}

                    {show === 'active' && (
                        <>
                            {!inReorder && !offline && <NoRoomLine courses={activeProjects} className="mb-4 max-w-2xl" />}
                            {/* Over the cards: the courses behind schedule, said
                                once, at a reading width so each pace sits near
                                its name. */}
                            {!inReorder && !offline && behind.length > 0 && (
                                <BehindLine items={behind} onRescheduled={() => { void loadSchedule(); }} className="mb-4 max-w-2xl" />
                            )}
                            {inReorder ? (
                                <ReorderList
                                    items={activeProjects}
                                    sensors={sensors}
                                    accessibility={dragA11y}
                                    onDragStart={handleDragStart}
                                    onDragEnd={e => { void handleDragEnd(e); }}
                                    onSwap={(id, otherId) => { void swapProjects(id, otherId); }}
                                />
                            ) : (
                                <div className={COMPACT_GRID} data-card-grid="" data-few={counts.active <= FEW_CARDS ? '' : undefined}>
                                    {hereFirst(activeProjects).map(project => <ProjectCard key={project.id} project={project} away={isAway(project)} />)}
                                    {awayCards}
                                </div>
                            )}

                            {projects.length + named.length > 0 && counts.active === 0 && (
                                <p className="py-12 text-center text-slate-500 dark:text-slate-400">
                                    {t("Nothing in progress. Start one with New course.")}
                                </p>
                            )}
                        </>
                    )}

                    {show !== 'active' && (() => {
                        const items = show === 'finished' ? finishedProjects : archivedProjects;
                        if (!counts[show]) {
                            return (
                                <p className="py-12 text-center text-slate-500 dark:text-slate-400">
                                    {show === 'finished' ? t("Nothing finished yet. A course you finish moves here.")
                                            : t("Nothing archived. A course you archive leaves Active and waits here.")}
                                </p>
                            );
                        }
                        return (
                            <div className={COMPACT_GRID}>
                                {hereFirst(items).map(p => <RecordCard key={p.id} project={p} away={isAway(p)} onChanged={recordChanged} />)}
                                {awayCards}
                            </div>
                        );
                    })()}

                    {/* With the computer unreachable the list is unknown, not empty: the
                        line under the header says so, and "No courses yet" would be false.
                        So it is before any load has brought the list back. */}
                    {empty && <div className="max-w-2xl mx-auto"><ArrivingCourses>
                        <div className="text-center py-16">
                            <p className="text-slate-500 dark:text-slate-400 text-lg">{t("No courses yet")}</p>
                            <p className="text-slate-500 dark:text-slate-400 mt-1">
                                {t("Create your first course to get started")}
                            </p>
                            <Button variant="primary" size="lg" block={phoneNav} className="mt-5 relative isolate" icon={<Plus className="w-4 h-4" aria-hidden="true" />} onClick={openCreate}>
                                <LivingWater paused={showCreate || linkPage !== null || confirming} />
                                {t("New course")}
                            </Button>
                        </div>
                    </ArrivingCourses></div>}
                </div>

                {/* Keyed on the link: one opened while the dialog shows starts it afresh on that link. */}
                <NewProjectModal key={courseLink ?? ''} isOpen={showCreate} draft={draft} courseLink={courseLink} toForm={toForm} onClose={closeCreate} />
                {linkPage && <CourseLinkPage course={linkPage.course} busy={importing} onAct={actOnLink} onClose={closeLinkPage} />}
            </div>
        </>
    );
}