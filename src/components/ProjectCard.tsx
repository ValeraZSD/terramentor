// An active course on the Projects page: its name, how far along it is, and
// Study. Built on the same CompactCard as a finished or archived course, so
// the three views are one family of cards.
//
// What the card no longer carries, and where the learner finds it now:
//   - dates, the pace pill and its sentence: the course's plan (`Open plan` in
//     this card's menu and on the course's own pages);
//   - "behind schedule": said once for the whole page, above the cards
//     (projects/BehindLine.tsx), never a warning per card;
//   - the description and where it was made from: the course itself, and
//     `Open the source` in the menu;
//   - the drag handle: the page's Reorder mode (projects/ReorderList.tsx).
import { useState, useRef } from 'react';
import { useStore } from '../store';
import { Project } from '../types';
import { useAICreationContext } from './aiCreationContext';
import Modal from './Modal';
import ExportProjectModal from './ExportProjectModal';
import TaskFailure from './TaskFailure';
import { Trash2, MoreVertical, Edit2, Upload, Loader2, CheckCircle2, Archive, RotateCcw, BookPlus, Trophy, Play, ExternalLink, CircleAlert, CalendarDays } from 'lucide-react';
import { MaterialPassPanel } from './ExternalAuthoring';
import ProjectFormFields from './ProjectFormFields';
import LeftOutParts, { leftOutOf } from './creation/LeftOutParts';
import { Button, IconButton } from './ui/Button';
import ProgressBar from './ui/ProgressBar';
import { cx, FOCUS_RING } from './ui/vocabulary';
import { MenuItem, MenuPopover, menuTriggerKeys } from './ui/Popover';
import { AwayCard } from './projects/AwayCard';
import { CompactCard } from './projects/CompactCard';
import { useCourseDownload } from './projects/download';
import { useDropFlash } from '../hooks/useDropFlash';
import { useServerDown } from '../hooks/useServerDown';
import { useTranslation } from 'react-i18next';
import { cardsOrWaiting, countsInCards } from '../utils/projectShape';
import { failureFix } from '../utils/failureCause';
import { isWrittenInPhases } from '../utils/tree';
import { continueCreationForProject } from './creation/creationRuns';
import { sourceOf } from './projects/madeFrom';
import { changedOf } from '../utils/changedOf';
import { api } from '../api';
import { useNumberFormat } from '../hooks/useNumberFormat';

/** `away`: it is not on this device, and the computer cannot be reached. A dialog open on it stays, with what was typed. */
export default function ProjectCard({ project, away = false }: { project: Project; away?: boolean }) {
    const { t } = useTranslation();
    const openProject = useStore(s => s.openProject);
    const studyProject = useStore(s => s.studyProject);
    const deleteProject = useStore(s => s.deleteProject);
    const openCompletion = useStore(s => s.openCompletion);
    const updateProject = useStore(s => s.updateProject);
    const showConfirm = useStore(s => s.showConfirm);
    const addToast = useStore(s => s.addToast);
    const loadProjects = useStore(s => s.loadProjects);
    const setShowScheduleModal = useStore(s => s.setShowScheduleModal);
    const num = useNumberFormat();
    const { isProjectGenerating, openGenerationModal } = useAICreationContext();

    // A course made from a link, a file or a title is written in one call
    // (`creation_state`, server/projectSummary.js): while it is, the card
    // says "Writing the topics…" in place of its progress and Study; if it
    // ended with no topics, it says so and offers Try again. A run in phases
    // keeps its own button to the run's screen, and one that stopped before
    // its first topic is a course that failed too: Study would open nothing.
    const building = project.creation_state === 'building';
    const isGenerating = !building && isProjectGenerating(project.id);
    const stoppedEmpty = isWrittenInPhases(project) && !project.topic_count && !project.ai_generating && !isGenerating;
    const failed = project.creation_state === 'failed' || stoppedEmpty;
    const unwritten = building || failed;
    const source = sourceOf(project);
    const [retrying, setRetrying] = useState(false);
    // Why its writing failed, when that is something to put right first (an
    // empty account, a refused key): the card then leads to the reason and the
    // button that helps, for the same call again would only fail again. The
    // newest run of the course speaks; with no record left, Try again.
    const why = useStore(s => {
        if (!failed) return null;
        const last = s.aiTasks
            .filter(task => task.projectId === project.id && (task.kind === 'create_project' || task.kind === 'short_course'))
            .reduce<typeof s.aiTasks[number] | null>((a, b) => (a && a.createdAt > b.createdAt ? a : b), null);
        const failure = last?.status === 'error' ? last.failure : null;
        return failure && ['credit', 'settings'].includes(failureFix(failure)) ? failure : null;
    });
    const [showWhy, setShowWhy] = useState(false);
    const hasWindow = !!(project.start_date && project.deadline);

    const down = useServerDown();
    const [showMenu, setShowMenu] = useState(false);
    if (away && showMenu) setShowMenu(false);
    const [showEdit, setShowEdit] = useState(false);
    const [showExport, setShowExport] = useState(false);
    const [showMaterial, setShowMaterial] = useState(false);
    const [editName, setEditName] = useState(project.name);
    const [editDescription, setEditDescription] = useState(project.description);
    const [editColor, setEditColor] = useState(project.color);
    const [editIcon, setEditIcon] = useState(project.icon);
    const [editLanguage, setEditLanguage] = useState(project.content_language || '');
    const [editSearchWords, setEditSearchWords] = useState(project.search_words ?? '');
    // The course as it was when the dialog opened: only what was changed since
    // is sent. Another device may have renamed it meanwhile, and the model may
    // have written its search words, which an untouched field must neither
    // empty nor stamp as the learner's.
    const editFrom = useRef(project);

    // A card just moved in Reorder mode lights up once it is back in the grid.
    const flash = useDropFlash(`project:${project.id}`);

    // A project nothing is teaching measures itself in CARDS MET, not topics
    // completed: nothing will ever mark its nodes complete, so the leaf-status
    // ratio described a real 1,501-card import as "0 / 1 items, 0%". The rule
    // is `countsInCards` (utils/projectShape.ts), shared with every other
    // screen that asks it: a collection with no topics at all measures itself
    // in cards however its teaching switch is set.
    const cards = project.card_count ?? 0;
    const topics = project.topic_count ?? 0;
    const isDeck = countsInCards({ teaches: project.teaches, topics, cards: cardsOrWaiting(project) });
    // The bar is the one number the server computes for every surface
    // (`server/progress.js`): a topic closed by hand counts 1, a topic whose
    // content is cards counts the share of them met, and every topic weighs
    // the same.
    const progress = Math.round((project.progress_fraction ?? 0) * 100);
    // A taught import has both halves and both are true, so the card prints
    // both: the count of topics closed, and the cards underneath it.
    const alsoHasCards = !isDeck && cards > 0;
    const noCards = isDeck && cards === 0;
    const cardsMet = noCards ? t("No cards yet") : t("{{value}} / {{value2}} cards met", { count: cards, value: num(project.seen_card_count || 0), value2: num(cards) });

    const handleDelete = async (e: React.MouseEvent) => {
        e.stopPropagation();
        setShowMenu(false);
        const confirmed = await showConfirm({
            title: t("Delete Course"),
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
        editFrom.current = project;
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

    // The plan (`ScheduleModal`, mounted at the app's root) holds the dates,
    // the pace verdict, the study days and Remove schedule: everything the
    // card's dates strip did, in the one place the course's own pages open.
    const handlePlan = (e: React.MouseEvent) => {
        e.stopPropagation();
        setShowMenu(false);
        setShowScheduleModal(true, project.id);
    };

    const changeStatus = async (e: React.MouseEvent, status: 'active' | 'completed' | 'archived') => {
        e.stopPropagation();
        setShowMenu(false);
        await updateProject(project.id, { status });
    };

    const status = project.status ?? 'active';

    // A course whose topics could not be written: the same call again, on the
    // input it was started with (the server kept it).
    const retry = async () => {
        if (stoppedEmpty) { continueCreationForProject(project.id, project.name, project.color); return; }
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
        const saved = await updateProject(project.id, changedOf(editFrom.current, {
            name: editName,
            description: editDescription,
            color: editColor,
            icon: editIcon,
            content_language: editLanguage,
            search_words: editSearchWords.trim(),
        }));
        if (saved) setShowEdit(false);
    };

    // The options menu is a `MenuPopover`, portalled to the body for the same
    // reason the dialogs are (see `Modal`).
    const menuBtnRef = useRef<HTMLButtonElement>(null);
    const download = useCourseDownload(project, { menuRef: menuBtnRef, close: () => setShowMenu(false) });

    const menu = (
        <>
            <IconButton
                ref={menuBtnRef}
                onClick={e => { e.stopPropagation(); setShowMenu(o => !o); }}
                onKeyDown={menuTriggerKeys(() => setShowMenu(true))}
                label={t("Course options")}
                tooltip={false}
                aria-haspopup="menu"
                aria-expanded={showMenu}
                icon={<MoreVertical className="w-4 h-4" />}
            />
            <MenuPopover open={showMenu} onClose={() => setShowMenu(false)} anchorRef={menuBtnRef} label={t("Course options")} align="end">
                {source?.url && (
                    <MenuItem icon={<ExternalLink className="w-4 h-4" />} href={source.url} onSelect={() => setShowMenu(false)}>
                        {t("Open the source")}
                    </MenuItem>
                )}
                <MenuItem disabled={down} onSelect={handleEdit} icon={<Edit2 className="w-4 h-4" />}>
                    {t("Edit")}
                </MenuItem>
                <MenuItem disabled={down} onSelect={handleExport} icon={<Upload className="w-4 h-4" />}>
                    {t("Export")}
                </MenuItem>
                {!unwritten && download.item}
                {/* Nothing to plan before its topics are written. */}
                {!unwritten && (
                    <MenuItem disabled={down} onSelect={handlePlan} icon={<CalendarDays className="w-4 h-4" />}>
                        {hasWindow ? t("Open plan") : t("Set dates")}
                    </MenuItem>
                )}
                {/* A deck has no phases and no topics to write readings for:
                    its material is its cards. Nor has a course whose topics
                    are not written. */}
                {!isDeck && !unwritten && (
                    <MenuItem disabled={down} onSelect={handleAddMaterial} icon={<BookPlus className="w-4 h-4" />}>
                        {t("Add material")}
                    </MenuItem>
                )}
                {/* The finished-project screen shows itself once, the moment
                    the last item is done. This is how it is reached afterwards. */}
                {(progress >= 100 || status === 'completed') && (
                    <MenuItem disabled={down} onSelect={handleSummary} icon={<Trophy className="w-4 h-4 text-amber-500" />}>
                        {t("Summary")}
                    </MenuItem>
                )}

                <div className="my-1 h-px bg-slate-100 dark:bg-slate-600" />

                {/* Nothing to complete before its topics are written: a build
                    landing later would fill a finished course. */}
                {status !== 'completed' && !unwritten && (
                    <MenuItem disabled={down} onSelect={e => changeStatus(e, 'completed')} icon={<CheckCircle2 className="w-4 h-4 text-emerald-500" />}>
                        {t("Mark completed")}
                    </MenuItem>
                )}
                {status !== 'archived' && (
                    <MenuItem disabled={down} onSelect={e => changeStatus(e, 'archived')} icon={<Archive className="w-4 h-4" />}>
                        {t("Archive")}
                    </MenuItem>
                )}

                <div className="my-1 h-px bg-slate-100 dark:bg-slate-600" />

                <MenuItem disabled={down} tone="danger" onSelect={handleDelete} icon={<Trash2 className="w-4 h-4" />}>
                    {t("Delete")}
                </MenuItem>
            </MenuPopover>
        </>
    );

    // Over the bar: what the course holds and how much of it is done, or,
    // while its topics are written or it is downloaded, that.
    const meta = building ? (
        <span data-row="state" role="status" className="inline-flex items-center gap-1.5 min-w-0 text-accent-fg">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" /> {t("Writing the topics…")}
        </span>
    ) : failed ? (
        <span data-row="state" role="status" className="inline-flex items-center gap-1.5 min-w-0 text-amber-700 dark:text-amber-300">
            <CircleAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {t("Its topics could not be written.")}
        </span>
    ) : download.row ? download.row : isGenerating ? (
        // A run writing more of it in phases: said where "Writing the
        // topics…" is said, and it opens that run. In the footer it was a third
        // control beside the bar and Study, squeezing the bar to a stub.
        <button
            type="button"
            data-row="generating"
            onClick={e => { e.stopPropagation(); openGenerationModal(project.id); }}
            title={t("View AI generation progress")}
            className={cx('inline-flex items-center gap-1.5 min-w-0 py-0.5 rounded text-accent-fg can-hover:hover:underline', FOCUS_RING)}
        >
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" /> {t("AI generating…")}
        </button>
    ) : (
        // Each count is one unit when the line wraps: larger text broke
        // "63 / 297 cards met" after "63 /". The dot sits in each unit's
        // start padding and the row is pulled back by that padding inside a
        // clipping box, so a unit that starts a line hides its dot: a wrap
        // never leaves "·" dangling at a line's end or start.
        <span data-row="counts" className="min-w-0 overflow-hidden">
            <span className="flex flex-wrap -ms-4">
                <span className="whitespace-nowrap ps-4">{isDeck ? cardsMet : t("{{done}} / {{total}} topics", { count: topics, done: num(project.completed_topic_count || 0), total: num(topics) })}</span>
                {alsoHasCards && <span className="relative whitespace-nowrap ps-4 before:absolute before:start-1.5 before:content-['·']" data-sep="">{cardsMet}</span>}
                {download.mark && <span className="relative whitespace-nowrap ps-4 before:absolute before:start-1.5 before:content-['·']" data-sep="">{download.mark}</span>}
            </span>
        </span>
    );

    // The footer: the counts over the bar and its number, then the card's one
    // action. Study goes straight into the course's stream; Try again for a
    // course whose writing failed; nothing while it is written. A course still
    // being written in phases keeps a way to watch that run.
    const study = status === 'active' && !noCards && (
        <Button
            variant="neutral"
            className="shrink-0"
            onClick={e => { e.stopPropagation(); studyProject(project.id); }}
            title={t("Study {{name}}", { name: project.name })}
            icon={<Play className="w-4 h-4" aria-hidden="true" />}
        >
            {t("Study")}
        </Button>
    );
    const footer = building ? (
        // A button's height, so it sits where a failed card's Try again row does.
        <div className="text-sm min-h-10 flex items-center">{meta}</div>
    ) : failed ? (
        <div className="flex items-center gap-3 text-sm">
            <span className="flex-1 min-w-0">{meta}</span>
            {why && !retrying ? (
                <Button
                    variant="neutral"
                    title={t("Why “{{label}}” was not finished", { label: project.name })}
                    onClick={e => { e.stopPropagation(); setShowWhy(true); }}
                >
                    {t("See why")}
                </Button>
            ) : (
                <Button
                    variant="neutral"
                    busy={retrying}
                    disabled={down}
                    title={t("Try again: {{name}}", { name: project.name })}
                    onClick={e => { e.stopPropagation(); void retry(); }}
                    icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                >
                    {t("Try again")}
                </Button>
            )}
        </div>
    ) : (
        // How far along, said in words and drawn as the bar under them, then
        // the card's one action. The counts sit on the bar they explain, so
        // every card of a row has them at one height: beside a one-line name
        // they sat under it, a line higher than beside a two-line name.
        <div>
            <div className="mb-2 flex text-sm text-slate-500 dark:text-slate-400">{meta}</div>
            {/* The bar and its number are the course's own while it is
                downloaded too: with the download's on them, one that was half
                done read as lost. */}
            <div className="flex items-center gap-3">
                <ProgressBar decorative value={progress} max={100} size="sm" tone={progress >= 100 ? 'success' : 'accent'} className="flex-1 min-w-8" />
                {/* A floor of four digits' width, end-aligned: "7%" beside "40%"
                    otherwise ended one card's bar a digit later than the next. */}
                <span data-row="percent" className="shrink-0 min-w-[4.5ch] text-end text-sm tabular-nums text-slate-600 dark:text-slate-300">{t("{{pct}}%", { pct: num(progress) })}</span>
                {/* Outlined, not filled: one filled button per card in the course's
                    colour made a grid of many loud hues whose colour said nothing
                    (a red one read as danger, navy as disabled). The colour stays
                    on the icon tile and the bar; New course is the page's one fill. */}
                {study}
            </div>
        </div>
    );

    return (
        <>
            {away ? <AwayCard course={project} row={download.row} /> : <CompactCard
                data="active"
                color={project.color}
                icon={project.icon}
                name={project.name}
                description={project.description}
                menu={menu}
                footer={footer}
                onOpen={() => openProject(project.id)}
                style={flash?.style}
                className={flash?.className}
            />}

            <Modal isOpen={showEdit} onClose={() => setShowEdit(false)} title={t("Edit Course")} maxWidth="max-w-md" footer={<>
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
                        descriptionRows={9}
                        projectId={project.id}
                        namePlaceholder={project.name}
                        descriptionPlaceholder={project.description || t("No description")}
                        nameAutoFocus={true}
                        underDescription={<LeftOutParts titles={leftOutOf(project.left_out)} projectId={project.id} />}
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

            {showWhy && why && <TaskFailure failure={why} onClose={() => setShowWhy(false)} onRetry={down ? undefined : () => { setShowWhy(false); void retry(); }} />}

            {/* Mounted per opening: a tick left on or off for one file must not decide the next. */}
            {showExport && <ExportProjectModal
                isOpen
                onClose={() => setShowExport(false)}
                initialProjectId={project.id}
            />}
        </>
    );
}
