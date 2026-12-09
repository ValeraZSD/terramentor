import { useState, useRef } from 'react';
import { FOCUS_RING } from './ui/vocabulary';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useStore } from '../store';
import { Project, ScheduleOverviewRow } from '../types';
import { useAICreationContext } from './aiCreationContext';
import ProjectDates from './schedule/ProjectDates';
import ProgressRing from './ProgressRing';
import Modal from './Modal';
import ExportProjectModal from './ExportProjectModal';
import { Trash2, MoreVertical, Edit2, Upload, Loader2, CheckCircle2, Archive, RotateCcw, BookPlus, Trophy, Play, CalendarX, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, ExternalLink, CircleAlert } from 'lucide-react';
import { MaterialPassPanel } from './ExternalAuthoring';
import ProjectFormFields from './ProjectFormFields';
import { Button, IconButton } from './ui/Button';
import { MenuItem, MenuPopover, menuTriggerKeys } from './ui/Popover';
import { ProjectIcon } from './ProjectIcon';
import { useAccentVars } from '../hooks/useAccentVars';
import { useDropFlash } from '../hooks/useDropFlash';
import { useSidewaysInGrid } from '../hooks/useDragA11y';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '../utils/locale';
import { countsInCards } from '../utils/projectShape';
import { sourceOf } from './projects/madeFrom';
import { api } from '../api';
import { useNumberFormat } from '../hooks/useNumberFormat';

interface Props {
    project: Project;
    /** Its row of the schedule overview (pace, open topics, drift); undefined
     *  until that loads, when the dates strip still prints the window. */
    schedule?: ScheduleOverviewRow;
    /** After the dates strip wrote, so the grid re-reads every card's pace. */
    onScheduleChanged?: () => void;
    isDragOverlay?: boolean;
    /** Moves the card one place earlier (-1) or later (1): the same reorder as
     *  a drag, from the menu, for anyone who cannot drag (WCAG 2.5.7). Absent
     *  where there is no order to change; a direction is absent at its end. */
    onMove?: { up?: () => void; down?: () => void };
}

export default function ProjectCard({ project, schedule, onScheduleChanged, isDragOverlay, onMove }: Props) {
    const { t } = useTranslation();
    const openProject = useStore(s => s.openProject);
    const studyProject = useStore(s => s.studyProject);
    const deleteProject = useStore(s => s.deleteProject);
    const removeSchedule = useStore(s => s.removeSchedule);
    const openCompletion = useStore(s => s.openCompletion);
    const updateProject = useStore(s => s.updateProject);
    const showConfirm = useStore(s => s.showConfirm);
    const addToast = useStore(s => s.addToast);
    const loadProjects = useStore(s => s.loadProjects);
    const num = useNumberFormat();
    const { isProjectGenerating, openGenerationModal } = useAICreationContext();

    // A course made from a link, a file or a title is written in one call
    // (`creation_state`, server/projectSummary.js): while it is, the card
    // shows "Writing the topics…" in place of its dates and Study; if it
    // ended with no topics, it shows that and offers Try again. A run in
    // phases keeps its own button to the run's screen.
    const building = project.creation_state === 'building';
    const failed = project.creation_state === 'failed';
    const unwritten = building || failed;
    const isGenerating = !building && isProjectGenerating(project.id);
    // Where it was made from (a site, a file), named under the name.
    const source = sourceOf(project);
    const [retrying, setRetrying] = useState(false);
    const hasWindow = !!(project.start_date && project.deadline);

    const [showMenu, setShowMenu] = useState(false);
    const [showEdit, setShowEdit] = useState(false);
    const [showExport, setShowExport] = useState(false);
    const [showMaterial, setShowMaterial] = useState(false);
    const [editingDates, setEditingDates] = useState(false);
    const [editName, setEditName] = useState(project.name);
    const [editDescription, setEditDescription] = useState(project.description);
    const [editColor, setEditColor] = useState(project.color);
    const [editIcon, setEditIcon] = useState(project.icon);
    const [editLanguage, setEditLanguage] = useState(project.content_language || '');
    const [editSearchWords, setEditSearchWords] = useState(project.search_words ?? '');
    // What the field held when the dialog opened: the model may write the
    // words while it is open, and an untouched field must not then be sent as
    // the learner's '' over them.
    const [openedSearchWords, setOpenedSearchWords] = useState(project.search_words ?? '');

    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: project.id,
        disabled: isDragOverlay
    });
    // The overlay flying home lights up too, so the flash starts at the drop
    // and the card it lands on (hidden until then) carries it on.
    const flash = useDropFlash(`project:${project.id}`);

    // Theme this card's accent (e.g. the "AI generating" badge) to its own colour.
    const accent = useAccentVars(project.color);
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.3 : 1,
        zIndex: isDragging ? 1000 : undefined,
        ...accent,
        ...flash?.style,
    } as React.CSSProperties;

    // A project nothing is teaching measures itself in CARDS MET, not topics
    // completed: nothing will ever mark its nodes complete, so the leaf-status
    // ratio described a real 1,501-card import as "0 / 1 items, 0%" —
    // a true statement about a denominator nobody chose. The test was "is this
    // an Anki import", which is why a course full of cards could never show the
    // card number and an import could never show the topic one. It is now
    // whichever metric can actually move: switch teaching on for an import with
    // named subdecks and its 32 topics become the measure.
    const cards = project.card_count ?? 0;
    const topics = project.topic_count ?? 0;
    // …and a collection with no topics at all measures itself in cards however
    // its teaching switch is set: 30 "Stage N" slices are not 30 things to
    // finish, so counting them would put the card back where it started with a
    // denominator of a different shape.
    // The rule is `countsInCards` (utils/projectShape.ts), shared with every
    // other screen that asks it — this card is where it was first written.
    const isDeck = countsInCards({ teaches: project.teaches, topics, cards });
    // The RING is the one number the server computes for every surface
    // (`server/progress.js`): a topic closed by hand counts 1, a topic whose
    // content is cards counts the share of them met, and every topic weighs the
    // same. The count of ticks reads a deck with six named subdecks and 471
    // cards met as 0%.
    const progress = Math.round((project.progress_fraction ?? 0) * 100);
    // A taught import has both halves and both are true, so the card prints
    // both: the count of topics closed, and the cards underneath it.
    const alsoHasCards = !isDeck && cards > 0;
    const phases = project.phase_count ?? 0;

    const handleDelete = async (e: React.MouseEvent) => {
        e.stopPropagation();
        setShowMenu(false);
        const confirmed = await showConfirm({
            title: t("Delete Project"),
            message: t("Delete \"{{name}}\" and all its contents? You can bring it back from Recently deleted in Settings.", { name: project.name }),
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (!confirmed) return;
        await deleteProject(project.id);
    };

    const handleEdit = (e: React.MouseEvent) => {
        e.stopPropagation();
        setEditName(project.name);
        setEditDescription(project.description);
        setEditColor(project.color);
        setEditIcon(project.icon);
        setEditLanguage(project.content_language || '');
        setEditSearchWords(project.search_words ?? '');
        setOpenedSearchWords(project.search_words ?? '');
        setShowEdit(true);
        setShowMenu(false);
    };

    const handleExport = (e: React.MouseEvent) => {
        e.stopPropagation();
        setShowExport(true);
        setShowMenu(false);
    };

    const handleAddMaterial = (e: React.MouseEvent) => {
        e.stopPropagation();
        setShowMaterial(true);
        setShowMenu(false);
    };

    const handleSummary = (e: React.MouseEvent) => {
        e.stopPropagation();
        setShowMenu(false);
        openCompletion(project.id);
    };

    /**
     * Take the schedule away: the window, every topic date the engine wrote and
     * the baseline (`removeSchedule`, server/scheduling.js), after the same
     * confirm the workspace's schedule dialog asks. Nothing is lost that setting
     * dates again does not rebuild: the study week is kept, so the same two
     * dates reproduce the same plan, and progress is never touched.
     */
    const handleRemoveSchedule = async (e?: React.MouseEvent) => {
        e?.stopPropagation();
        setShowMenu(false);
        // The button's own words, so the dialog answers the press it follows.
        // The button is red (it takes something away); the dialog is a warning,
        // not a danger: nothing is deleted, the same two dates rebuild the plan.
        const confirmed = await showConfirm({
            title: t("Remove schedule"),
            message: t("Remove this project's dates? Its topics lose their planned days. Your progress is not affected."),
            confirmLabel: t("Remove schedule"),
            variant: 'warning',
        });
        if (confirmed) {
            // A refused remove leaves the editor open: the dates are still there.
            if (await removeSchedule(project.id)) { setEditingDates(false); onScheduleChanged?.(); }
        }
    };

    const changeStatus = async (e: React.MouseEvent, status: 'active' | 'completed' | 'archived') => {
        e.stopPropagation();
        setShowMenu(false);
        await updateProject(project.id, { status });
    };

    const status = project.status ?? 'active';

    const retry = async (e: React.MouseEvent) => {
        e.stopPropagation();
        setRetrying(true);
        try {
            await api.retryShortCourse(project.id);
            await loadProjects({ silent: true });
        } catch (err) {
            const error = err as { data?: { reason?: string } } & Error;
            addToast('error', t("Could not write it"), error.data?.reason === 'no_ai' ? t("Writing it needs an AI connection.") : error.message);
        } finally {
            setRetrying(false);
        }
    };

    const handleSaveEdit = async () => {
        // A refused edit (search words with markup, an empty name) keeps the
        // dialog open: closing it threw away every field the learner had typed.
        const saved = await updateProject(project.id, {
            name: editName,
            description: editDescription,
            color: editColor,
            icon: editIcon,
            content_language: editLanguage,
            // Sent only when changed: an untouched field must not stamp the
            // model's words as the learner's, and a new name gets new ones.
            ...(editSearchWords.trim() !== openedSearchWords.trim() ? { search_words: editSearchWords.trim() } : {}),
        });
        if (saved) setShowEdit(false);
    };

    // The options menu is a `MenuPopover`, portalled to the body for the same
    // reason the dialogs are (see `Modal`): the archived and completed grids
    // dim themselves with `opacity-70`, and a menu inside that subtree is
    // painted at 70% alpha with the cards behind it showing through.
    const menuBtnRef = useRef<HTMLButtonElement>(null);
    // The move arrows point where the card will go (see useSidewaysInGrid).
    const sideways = useSidewaysInGrid(menuBtnRef);
    const EarlierIcon = sideways ? ArrowLeft : ArrowUp;
    const LaterIcon = sideways ? ArrowRight : ArrowDown;

    const progressColor = progress === 100 ? '#22C55E' : project.color;

    return (
        <>
            <div
                ref={setNodeRef}
                style={style}
                // The whole card opens the project for the pointer; the keyboard
                // and a screen reader reach that through the title below. As a
                // button role holding Study, the ⋮ menu and the drag handle, the
                // card was buttons inside a button.
                onClick={() => !isDragging && openProject(project.id)}
                // Border and shadow animate; OPACITY must not. dnd-kit hides
                // the dropped card (opacity 0) while the overlay lands on its
                // slot and shows it again at the end, and a plain `transition`
                // faded it back in over 150 ms: the card blinked out for two
                // frames after every drop.
                className={`w-full h-full bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:border-slate-300 dark:hover:border-slate-600 hover:shadow-md transition-[border-color,box-shadow] group flex flex-col ${isDragging ? 'shadow-2xl' : ''} ${isDragging || isDragOverlay ? 'drag-ring' : ''} ${flash?.className ?? ''}`}
            >
                <div
                    {...attributes}
                    {...listeners}
                    onClick={e => e.stopPropagation()}
                    title={t("Drag to reorder (press and hold on touch)")}
                    aria-label={t("Move {{name}}", { name: project.name })}
                    // Shown while it holds keyboard focus too: a focus stop
                    // nobody can see is a trap.
                    className={`flex justify-center py-2.5 rounded-t-2xl cursor-grab active:cursor-grabbing transition touch-pan-y can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:focus-visible:opacity-100 ${FOCUS_RING}`}
                >
                    <div className="flex gap-1">
                        {[...Array(5)].map((_, i) => (
                            <div key={i} className="w-1.5 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                        ))}
                    </div>
                </div>

                <div className="px-5 pb-5 flex-1 flex flex-col">
                    {/* The name sits BESIDE the mark, in the row the mark used to
                        have to itself. The Completed and Archived chips that
                        shared that row are gone: the section a card is filed
                        under already says it, three times a row. */}
                    <div className="flex items-center gap-3 mb-3">
                        {/* The card's accent is the project's colour made
                            safe for a white label (`useAccentVars` above), so
                            a white drawing on it reads on every swatch. */}
                        <div className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl shrink-0 bg-accent text-white">
                            <ProjectIcon icon={project.icon} className="h-6 w-6" />
                        </div>

                        <div className="min-w-0 flex-1">
                            <h3 className="font-semibold text-slate-900 dark:text-white text-lg leading-snug">
                                <button data-row="title"
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); if (!isDragging) openProject(project.id); }}
                                    aria-label={t("Open {{name}}", { name: project.name })}
                                    title={project.name}
                                    // Three lines, not two: beside the mark the
                                    // name has two thirds of the card's width,
                                    // and two lines cut "… / CCVX Deficiency
                                    // Exam" off names that fitted below it.
                                    className={`-mx-1 px-1 line-clamp-3 text-start rounded ${FOCUS_RING}`}
                                >
                                    {/* The name keeps its own direction (punctuation at its end) while the line stays on the card's start edge. */}
                                    <bdi>{project.name}</bdi>
                                </button>
                            </h3>
                            {source && (
                                <p data-row="source" className="mt-0.5 flex items-center gap-1.5 min-w-0 text-sm text-slate-500 dark:text-slate-400">
                                    <source.Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                    <bdi dir="auto" className="truncate" title={source.name}>{source.name}</bdi>
                                    {/* Made from several sources: the first, and how many more. */}
                                    {source.more > 0 && <span className="shrink-0">{t("+{{n}} more", { n: num(source.more) })}</span>}
                                </p>
                            )}
                        </div>

                        <div className="relative self-start shrink-0">
                            {/* Hover-reveal only where a hover pointer exists. On touch this was
                                `opacity-0` forever, so Edit / Export / status changes were
                                unreachable on a phone. Keyboard focus reveals it too. */}
                            <IconButton
                                ref={menuBtnRef}
                                onClick={e => { e.stopPropagation(); setShowMenu(o => !o); }}
                                onKeyDown={menuTriggerKeys(() => setShowMenu(true))}
                                label={t("Project options")}
                                tooltip={false}
                                aria-haspopup="menu"
                                aria-expanded={showMenu}
                                icon={<MoreVertical className="w-4 h-4" />}
                                className="can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:focus-visible:opacity-100 can-hover:aria-expanded:opacity-100"
                            />

                            <MenuPopover open={showMenu} onClose={() => setShowMenu(false)} anchorRef={menuBtnRef} label={t("Project options")} align="end">
                                    {source?.url && (
                                        <MenuItem icon={<ExternalLink className="w-4 h-4" />} href={source.url} onSelect={() => setShowMenu(false)}>
                                            {t("Open the source")}
                                        </MenuItem>
                                    )}
                                    <MenuItem onSelect={handleEdit} icon={<Edit2 className="w-4 h-4" />}>
                                        {t("Edit")}
                                    </MenuItem>
                                    <MenuItem onSelect={handleExport} icon={<Upload className="w-4 h-4" />}>
                                        {t("Export")}
                                    </MenuItem>
                                    {/* A deck has no phases and no topics to write
                                        readings for — its material is its cards. Nor
                                        has a course whose topics are not written. */}
                                    {!isDeck && !unwritten && (
                                        <MenuItem onSelect={handleAddMaterial} icon={<BookPlus className="w-4 h-4" />}>
                                            {t("Add material")}
                                        </MenuItem>
                                    )}

                                    {/* The finished-project screen shows itself once, the
                                        moment the last item is done. This is how it is
                                        reached afterwards. */}
                                    {(progress >= 100 || status === 'completed') && (
                                        <MenuItem onSelect={handleSummary} icon={<Trophy className="w-4 h-4 text-amber-500" />}>
                                            {t("Summary")}
                                        </MenuItem>
                                    )}

                                    {/* The strip on the card changes the dates;
                                        taking them away is rarer and asks first,
                                        so it lives with the other ways of
                                        changing what the project is. */}
                                    {hasWindow && (
                                        <MenuItem onSelect={handleRemoveSchedule} icon={<CalendarX className="w-4 h-4" />}>
                                            {t("Remove schedule")}
                                        </MenuItem>
                                    )}

                                    <div className="my-1 h-px bg-slate-100 dark:bg-slate-600" />

                                    {/* Nothing to complete before its topics are written:
                                        a build landing later would fill a finished course. */}
                                    {status !== 'completed' && !unwritten && (
                                        <MenuItem onSelect={e => changeStatus(e, 'completed')} icon={<CheckCircle2 className="w-4 h-4 text-emerald-500" />}>
                                            {t("Mark completed")}
                                        </MenuItem>
                                    )}
                                    {status !== 'archived' && (
                                        <MenuItem onSelect={e => changeStatus(e, 'archived')} icon={<Archive className="w-4 h-4" />}>
                                            {t("Archive")}
                                        </MenuItem>
                                    )}
                                    {status !== 'active' && (
                                        <MenuItem onSelect={e => changeStatus(e, 'active')} icon={<RotateCcw className="w-4 h-4" />}>
                                            {t("Move to active")}
                                        </MenuItem>
                                    )}
                                    {onMove?.up && (
                                        <MenuItem onSelect={e => { e.stopPropagation(); setShowMenu(false); onMove.up?.(); }} icon={<EarlierIcon className="w-4 h-4" />}>
                                            {t("Move earlier")}
                                        </MenuItem>
                                    )}
                                    {onMove?.down && (
                                        <MenuItem onSelect={e => { e.stopPropagation(); setShowMenu(false); onMove.down?.(); }} icon={<LaterIcon className="w-4 h-4" />}>
                                            {t("Move later")}
                                        </MenuItem>
                                    )}

                                    <div className="my-1 h-px bg-slate-100 dark:bg-slate-600" />

                                    <MenuItem tone="danger" onSelect={handleDelete} icon={<Trash2 className="w-4 h-4" />}>
                                        {t("Delete")}
                                    </MenuItem>
                            </MenuPopover>
                        </div>
                    </div>

                    {project.description && (
                        <p className="text-sm text-slate-500 dark:text-slate-400 line-clamp-3"><bdi>{project.description}</bdi></p>
                    )}

                    {/* When it runs and whether it is on pace, and the control
                        that changes both (what the Schedule screen was for).
                        `mt-auto` with the footer, so the strips of a row sit
                        level however long each description is. While a course
                        is being written this place is the way to watch it: a
                        control, not a badge, that opens the creation screen
                        over the grid while every other card stays usable. */}
                    <div className="mt-auto">
                        {building || failed ? null : isGenerating ? (
                            <div className="pt-4">
                                <Button
                                    variant="subtle"
                                    size="sm"
                                    className="whitespace-nowrap text-accent-fg"
                                    icon={<Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                                    onClick={e => { e.stopPropagation(); openGenerationModal(project.id); }}
                                    title={t("View AI generation progress")}
                                >
                                    {t("AI generating…")}
                                </Button>
                            </div>
                        ) : (
                            <ProjectDates
                                project={project}
                                row={schedule}
                                isDeck={isDeck}
                                editing={editingDates}
                                onEditingChange={setEditingDates}
                                onSaved={onScheduleChanged}
                                onRemove={() => { void handleRemoveSchedule(); }}
                                className="pt-4"
                            />
                        )}

                        {/* The ring and the counts are one reading, how far along
                            the course is, so they sit together on the left; Study
                            ends the row on the right. With the ring last, it sat
                            beside Study and away from the numbers it sums up. */}
                        <div className="flex items-center gap-3 pt-4 mt-4 border-t border-slate-100 dark:border-slate-700 min-h-14">
                            {building ? (
                                <span data-row="state" role="status" className="flex-1 inline-flex items-center gap-2 text-sm text-accent-fg min-w-0">
                                    <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" /> {t("Writing the topics…")}
                                </span>
                            ) : failed ? (
                                <span data-row="state" role="status" className="flex-1 inline-flex items-center gap-2 text-sm text-amber-700 dark:text-amber-300 min-w-0">
                                    <CircleAlert className="w-4 h-4 shrink-0" aria-hidden="true" /> {t("Its topics could not be written.")}
                                </span>
                            ) : (<>
                                <ProgressRing progress={progress} color={progressColor} size={40} />
                                <div className="flex-1 text-sm text-slate-500 dark:text-slate-400 min-w-0">
                                    {isDeck
                                        ? t("{{value}} / {{value2}} cards met", { count: cards, value: (project.seen_card_count || 0).toLocaleString(uiLocale()), value2: cards.toLocaleString(uiLocale()) })
                                        : <>
                                            {t("{{done}} / {{total}} topics", { count: topics, done: num(project.completed_topic_count || 0), total: num(topics) })}
                                            {/* The phases only where there are any: a course
                                                whose topics all sit at its top has none to count. */}
                                            {phases > 0 && <> · {t("{{value}} phases", { count: phases, value: num(phases) })}</>}
                                        </>}
                                    {alsoHasCards && (
                                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                            {t("{{value}} / {{value2}} cards met", { count: cards, value: (project.seen_card_count || 0).toLocaleString(uiLocale()), value2: cards.toLocaleString(uiLocale()) })}
                                        </div>
                                    )}
                                </div>
                            </>)}
                            {/* Study is the card's own action, and it goes
                                straight into the course's stream. Without it the
                                tile is a READ — a title, a count and a ring — and
                                a library of sixteen courses offers no way to
                                start any of them but to open one and hunt. It
                                sits INSIDE the footer row, so the tile does not
                                grow a line and break the grid's level rows.
                                Active courses only: a finished or archived one is
                                a record, and its menu still has Summary. A course
                                whose topics are being written has nothing to
                                study yet; one whose writing failed offers Try
                                again instead. */}
                            {failed ? (
                                <Button
                                    variant="neutral"
                                    className="shrink-0"
                                    busy={retrying}
                                    title={t("Try again: {{name}}", { name: project.name })}
                                    onClick={e => { void retry(e); }}
                                    icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                                >
                                    {t("Try again")}
                                </Button>
                            ) : !building && (project.status ?? 'active') === 'active' && (
                                <Button
                                    variant="primary"
                                    className="shrink-0"
                                    onClick={e => { e.stopPropagation(); studyProject(project.id); }}
                                    title={t("Study {{name}}", { name: project.name })}
                                    icon={<Play className="w-4 h-4" aria-hidden="true" />}
                                >
                                    {t("Study")}
                                </Button>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            <Modal isOpen={showEdit} onClose={() => setShowEdit(false)} title={t("Edit Project")} maxWidth="max-w-md" footer={<>
                <Button variant="quiet" onClick={() => setShowEdit(false)}>{t("Cancel")}</Button>
                <Button variant="primary" onClick={handleSaveEdit}>{t("Save Changes")}</Button>
            </>}>
                <div className="space-y-4">
                    <ProjectFormFields
                        name={editName}
                        setName={setEditName}
                        description={editDescription}
                        setDescription={setEditDescription}
                        color={editColor}
                        setColor={setEditColor}
                        icon={editIcon}
                        setIcon={setEditIcon}
                        language={editLanguage}
                        setLanguage={setEditLanguage}
                        searchWords={editSearchWords}
                        setSearchWords={setEditSearchWords}
                        searchWordsPending={project.search_words == null}
                        descriptionRows={7}
                        projectId={project.id}
                        namePlaceholder={project.name}
                        descriptionPlaceholder={project.description || t("No description")}
                        nameAutoFocus={true}
                    />
                </div>
            </Modal>

            <Modal
                isOpen={showMaterial}
                onClose={() => setShowMaterial(false)}
                title={t("Add material — {{name}}", { name: project.name })}
                maxWidth="max-w-xl"
            >
                <MaterialPassPanel projectId={project.id} />
            </Modal>

            <ExportProjectModal
                isOpen={showExport}
                onClose={() => setShowExport(false)}
                initialProjectId={project.id}
            />
        </>
    );
}