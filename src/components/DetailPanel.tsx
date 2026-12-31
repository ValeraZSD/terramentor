import { useState, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { useIsMobile } from '../hooks/useMediaQuery';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useIconOnlyClose } from '../hooks/useIconOnlyClose';
import { usePointerVerb } from '../utils/platform';
import { findNode, todayStr, parseDate, isLeafNode, structuralChildren, leafStatus, isReadyToProve } from '../utils/tree';
import { useOpenMasteryCheck } from '../hooks/useOpenMasteryCheck';
import Breadcrumbs from './Breadcrumbs';
import Checkbox from './Checkbox';
import ResourceList from './ResourceList';
import TopicPhotosSection from './TopicPhotosSection';
import MarkdownNotes from './MarkdownNotes';
import StudyTools from './StudyTools';
import { TopicStudyTime } from './studyTime/StudyTime';
import TopicEvidence from './evidence/TopicEvidence';
import TopicLesson from './TopicLesson';
import StatusBadge from './StatusBadge';
import ExternalSearchButton from './ExternalSearchButton';
import { ArrowLeft, FileText, MessageSquare, ListChecks, BookOpen, Layers, X, Calendar, AlertTriangle, Play, PenLine, ShieldCheck, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from './ui/Button';
import { Select } from './ui/Select';
import { k } from '../i18n';
import { uiLocale } from '../utils/locale';
import { ContinueCreationNote, isCreationNotice } from './creation/ContinueCreationOffer';
import OwnLine from './ui/OwnLine';
import TalkButton, { useTalkOffered } from './talk/TalkButton';
import { LoadFailed, useReloadOnReturn } from './LoadFailed';
import { useNodeText } from '../utils/nodeText';
import { percent } from '../utils/percent';
import { fromDevice } from '../offline/fromDevice';

type Tab = 'details' | 'questions';

const TOPIC_STATUSES = [
    { value: 'not_started', label: k("Not started") },
    { value: 'in_progress', label: k("In progress") },
    { value: 'completed', label: k("Completed") },
    { value: 'skipped', label: k("Skipped") },
] as const;

function formatDateShort(dateStr: string): string {
    const d = parseDate(dateStr);
    return d.toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export default function DetailPanel() {
    const { t, i18n } = useTranslation();
    const selectedNodeId = useStore(s => s.selectedNodeId);
    const tree = useStore(s => s.tree);
    const updateNode = useStore(s => s.updateNode);
    const selectNode = useStore(s => s.selectNode);
    const studyNode = useStore(s => s.studyNode);
    const currentProjectId = useStore(s => s.currentProjectId);
    const openMasteryCheck = useOpenMasteryCheck();
    // Only used to disambiguate a thin topic title in the video search.
    const projectName = useStore(s => s.projects.find(p => p.id === s.currentProjectId)?.name ?? null);
    const isMobile = useIsMobile();
    // A phone held upright: a page like the others one level down, with the back arrow first.
    const phoneNav = usePhoneNav();
    const pointerVerb = usePointerVerb();
    const largerUi = useStore(s => s.a11y.largerUi);
    const headerRow = useRef<HTMLDivElement>(null);
    // A phone's header with larger buttons: Close as just the X when that is
    // what lets the row fit one line (hooks/useIconOnlyClose.ts).
    const closeFitsAsX = useIconOnlyClose(headerRow, isMobile && !phoneNav && largerUi, i18n.language);
    // The talk button's room on a phone comes from Close's word, not the title.
    const talkOffered = useTalkOffered();

    const openAssistant = useStore(s => s.openAssistant);

    const [activeTab, setActiveTab] = useState<Tab>('details');
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [notes, setNotes] = useState('');
    const [status, setStatus] = useState<'not_started' | 'in_progress' | 'completed' | 'skipped'>('not_started');
    const [isNote, setIsNote] = useState(false);
    // The title is edited in the header, in place — click it and it becomes an
    // input. There is no separate Title field (and so no Save button), which
    // would show the same string twice.
    const [editingTitle, setEditingTitle] = useState(false);

    const node = selectedNodeId ? findNode(tree, selectedNodeId) : null;

    useEffect(() => {
        if (node) {
            setTitle(node.title);
            setStatus(node.status);
            setIsNote(!!node.is_note);
            setEditingTitle(false);
        }
    }, [node?.id]);
    // Renamed elsewhere (another computer, the assistant) while the topic is
    // open: the field starts from the title as it is now, or leaving it
    // untouched would write the old name back.
    const titleAtEdit = useRef<string | null>(null);
    // Counts the times the field was opened: a save that fails late must not
    // write over what was typed since.
    const titleEdits = useRef(0);
    const openTopic = useRef(selectedNodeId);
    openTopic.current = selectedNodeId;
    useEffect(() => {
        if (editingTitle) {
            if (titleAtEdit.current == null) titleEdits.current++;
            titleAtEdit.current ??= node?.title ?? '';
            return;
        }
        titleAtEdit.current = null;
        if (node) setTitle(node.title);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only when editing starts or ends, or the title moved
    }, [editingTitle, node?.title]);

    // The Overview and notes are not in the outline: they are read when the
    // topic opens (utils/nodeText.ts). The editors open only on the text read
    // for THIS topic, so neither ever shows empty over text that is there,
    // nor another topic's.
    const { text, error: textError, stale: textStale, loading: textLoading, reload: reloadText } = useNodeText(selectedNodeId);
    const [textFor, setTextFor] = useState<number | null>(null);
    useEffect(() => {
        if (!text || selectedNodeId == null) { setTextFor(null); return; }
        setDescription(text.description);
        setNotes(text.notes);
        setTextFor(selectedNodeId);
    }, [selectedNodeId, text?.description, text?.notes]);
    const textShown = textFor != null && textFor === selectedNodeId;
    // A link pressed in the search stands on this tab.
    const linkWanted = useStore(s => s.searchTarget?.kind === 'resource' && s.searchTarget.nodeId === selectedNodeId ? s.searchTarget : null);
    useEffect(() => { if (linkWanted) setActiveTab('details'); }, [linkWanted]);
    // Text from a downloaded course is to be read: saved over the computer's, an
    // edit of it would undo what was written there since.
    const textLocked = fromDevice(text);
    // A kept copy shown because the read failed is read again when the server is back.
    useReloadOnReturn(!!textError || textStale, reloadText, textLoading);
    // A read that takes a moment says so; one that answers at once flashes nothing.
    const [textSlow, setTextSlow] = useState(false);
    const waitingForText = textLoading && !text;
    useEffect(() => {
        setTextSlow(false);
        if (!waitingForText) return;
        const timer = window.setTimeout(() => setTextSlow(true), 300);
        return () => window.clearTimeout(timer);
    }, [waitingForText, selectedNodeId]);

    // Sync status changes from Categories to Details panel
    useEffect(() => {
        if (node) {
            setStatus(node.status);
        }
    }, [node?.status]);

    // Autosaves like every other field on this panel: Enter or blur commits,
    // Escape reverts. An empty title is a slip, not an intent — revert it.
    const commitTitle = async () => {
        setEditingTitle(false);
        const next = title.trim();
        if (!selectedNodeId || !node || !next || next === node.title || next === titleAtEdit.current) {
            setTitle(node?.title ?? '');
            return;
        }
        setTitle(next);
        // Not saved: the field opens again on what was typed, not on the old name.
        const edit = titleEdits.current;
        if (!await updateNode(selectedNodeId, { title: next }) && openTopic.current === selectedNodeId && titleEdits.current === edit) setTitle(next);
    };

    const cancelTitleEdit = () => {
        setTitle(node?.title ?? '');
        setEditingTitle(false);
    };

    // Overview (description) — the public curriculum blurb; autosaves via its
    // own markdown editor, same contract as My notes below.
    // Both editors answer with the store's verdict, so MarkdownNotes says
    // "Saved" only for a write that happened and keeps the text on a failure.
    // The field takes the new text only once it is written, and only if the
    // panel still shows that topic: a slow reply must not write topic A's text
    // into topic B's field.
    const handleDescriptionSave = async (value: string) => {
        const id = selectedNodeId;
        if (!id) return false;
        const ok = await updateNode(id, { description: value });
        if (ok && useStore.getState().selectedNodeId === id) setDescription(value);
        return ok;
    };

    // My notes (private) — saved independently by MarkdownNotes on save.
    const handleNotesChange = (value: string) => {
        setNotes(value);
    };

    const handleNotesSave = async (value: string) => {
        const id = selectedNodeId;
        if (!id) return false;
        const ok = await updateNode(id, { notes: value });
        if (ok && useStore.getState().selectedNodeId === id) setNotes(value);
        return ok;
    };

    const handleStatusChange = async (newStatus: typeof status) => {
        if (!selectedNodeId || !node) return;

        // 1. Optimistic UI update
        setStatus(newStatus);

        // 2. Await the store action
        const success = await updateNode(selectedNodeId, { status: newStatus });

        // 3. If the backend rejected it (and store swallowed it to open the modal),
        // revert the local UI state so it doesn't falsely show as "Completed".
        // Only while the panel still shows that topic: the next one has its own.
        if (!success && openTopic.current === selectedNodeId) {
            setStatus(node.status);
        }
    };

    const handleIsNoteChange = async (checked: boolean) => {
        if (!selectedNodeId) return;
        setIsNote(checked);
        if (!await updateNode(selectedNodeId, { is_note: checked ? 1 : 0 }) && openTopic.current === selectedNodeId) setIsNote(!checked);
    };

    // Schedule-derived values
    const today = todayStr();
    const effectiveNodeStatus = node
        ? (node.effectiveStatus || node.status)
        : 'not_started';
    const isClosed = effectiveNodeStatus === 'completed' || effectiveNodeStatus === 'skipped';
    // The Status list shows the status the tree beside it shows: a stored
    // "Not started" under seven answers would name the one status that is false.
    const shownStatus = leafStatus({ status, seen: node?.seen, attempts: node?.attempts });
    // And for the same reason "Not started" is not offered on such a topic:
    // it would store a value that reads straight back as In progress.
    const hasOwnWork = (node?.seen ?? 0) > 0 || (node?.attempts ?? 0) > 0;
    const isOverdue = node
        ? !!node.scheduled_end &&
        node.scheduled_end < today &&
        !isClosed
        : false;
    const isActive = node
        ? !!node.scheduled_start &&
        !!node.scheduled_end &&
        node.scheduled_start <= today &&
        node.scheduled_end >= today &&
        !isClosed
        : false;
    const hasSchedule = !!(node?.scheduled_start && node?.scheduled_end);

    if (!node) {
        return (
            <div className="flex items-center justify-center h-full text-slate-500 dark:text-slate-400">
                {t("Select a phase, section or topic to view details")}
            </div>
        );
    }

    // Leafness ignores note children: they're the topic's material, not
    // sub-work. A topic with only notes under it is still something you prove,
    // so it gets the status list rather than a rolled-up progress badge.
    const isLeaf = isLeafNode(node);
    const hasChildren = structuralChildren(node).length > 0;
    // A note holds no topics (the server refuses both of these). A section
    // holding topics gets no box at all, since ticking it could only be
    // refused, and a note inside a note keeps its ticked box locked, since
    // unticking would leave a topic inside one.
    const holdsTopics = !isNote && hasChildren;
    const insideNote = isNote && node.parent_id != null && !!findNode(tree, node.parent_id)?.is_note;
    // Late, and already known: what is left is the proof, so the card says
    // "Ready to prove" and offers the check instead of "Overdue". The topic
    // stays open and still counts as behind schedule.
    const readyToProve = isLeaf && !node.is_note
        && isReadyToProve({ status: effectiveNodeStatus, scheduled_end: node.scheduled_end, provable: node.provable }, today);
    const showOverdue = isOverdue && !readyToProve;

    return (
        <div className="h-full flex flex-col overflow-hidden">
            {/* Header — the node's ONE title. Ancestor trail (desktop only; a
                phone hasn't the width for it) then the title itself, editable in
                place. Both platforms get the same header so renaming works on
                either, and the title is never rendered twice. */}
            <div className={`${phoneNav ? 'px-2 py-1.5' : 'px-3 py-2'} border-b border-slate-200 dark:border-slate-700 flex-shrink-0`}>
                {/* The trail on its own line, and gone entirely while renaming.
                    Sharing the title's row left the field about forty pixels
                    wide on a 380px panel — you could not read what you were
                    typing, which is most of why renaming here felt broken.
                    Editing is a mode; nothing else in this header is needed
                    during it. */}
                {!isMobile && !editingTitle && <Breadcrumbs />}
                <div ref={headerRow} className="flex flex-wrap items-center gap-1">
                {phoneNav && (
                    <IconButton data-close="back" size="sm" onClick={() => selectNode(null)} label={t("Go back")} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />} />
                )}
                {editingTitle ? (
                    <input
                        value={title}
                        autoFocus
                        onChange={e => setTitle(e.target.value)}
                        onBlur={commitTitle}
                        onKeyDown={e => {
                            if (e.key === 'Enter') { e.preventDefault(); commitTitle(); }
                            else if (e.key === 'Escape') { e.preventDefault(); cancelTitleEdit(); }
                        }}
                        aria-label={t("Topic title")}
                        className="flex-1 min-w-0 px-2 py-1 text-sm font-medium rounded border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                ) : (
                    <button data-row="title"
                        onClick={() => setEditingTitle(true)}
                        title={t("{{title}} — {{pointerVerb}} to rename", { title: node.title, pointerVerb })}
                        /* The title takes whatever the buttons leave (they never
                           shrink). With larger text and buttons it keeps at
                           least 8rem: when the title and the buttons do not fit
                           on one line (a phone, a 420px panel), the buttons go
                           to a second line instead of squeezing the title to an
                           ellipsis or pushing Close past the panel's edge. On a
                           phone Close first gives up its word for the X, when
                           that is what keeps the row one line. 8rem
                           is a width the larger-UI floor keeps (index.css).
                           With the setting off the row stays one line. */
                        className="group flex-1 min-w-0 [html[data-larger-ui]_&]:min-w-[8rem] flex items-center gap-1.5 text-start px-2 py-1 rounded text-sm font-medium max-sm:px-1 max-sm:text-base max-sm:font-semibold max-sm:leading-tight text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                    >
                        {phoneNav
                            ? <span dir="auto" className="own-text min-w-0 line-clamp-2 break-words">{node.title}</span>
                            : <span className="min-w-0 truncate"><OwnLine>{node.title}</OwnLine></span>}
                        {/* Renaming was discoverable only by clicking text that
                            does not look clickable. Shown outright on touch,
                            which has no hover to reveal it with. */}
                        <PenLine
                            className="w-3.5 h-3.5 shrink-0 text-slate-400 opacity-0 transition-opacity can-hover:group-hover:opacity-100 group-focus-visible:opacity-100 touch:opacity-60"
                            aria-hidden="true"
                        />
                    </button>
                )}
                {/* Study this topic (or this section's topics) as a feed of
                    lessons, questions and cards — the same stream as the home
                    page, pointed at one thing, without waiting for the schedule
                    to bring it round. */}
                {!editingTitle && !node.is_note && currentProjectId != null && (
                    <Button
                        size="sm"
                        variant="primary"
                        onClick={() => studyNode(currentProjectId, node.id)}
                        title={isLeaf ? t("Study this topic now") : t("Study the topics in this section now")}
                        icon={<Play className="w-4 h-4" aria-hidden="true" />}
                        className="shrink-0"
                    >
                        {/* The word is never collapsed to the glyph. On a
                            phone this is the only way into a topic's lesson,
                            and a bare triangle among the row's icons is not
                            an instruction. It costs 38px, which the row has. */}
                        {t("Study")}
                    </Button>
                )}
                {/* The app's one assistant, which reads this topic off the
                    page by itself — the same mark as the top bar's Assistant.
                    In the header, not the tab strip: on a phone the strip
                    scrolls and its last item sat past the edge. */}
                {!editingTitle && !phoneNav && (
                    <IconButton
                        size="sm"
                        data-assistant=""
                        onClick={() => openAssistant()}
                        label={t("Ask the assistant")}
                        icon={<MessageSquare className={isMobile ? 'w-5 h-5' : 'w-4 h-4'} />}
                    />
                )}
                {/* The same topic, spoken (Labs): a new conversation about it. */}
                {!editingTitle && !node.is_note && <TalkButton about={{ nodeId: node.id }} iconClass={isMobile ? 'w-5 h-5' : 'w-4 h-4'} />}
                {/* Video explanations of this exact topic, one tap away — the
                    search people were doing by hand. */}
                {!editingTitle && <ExternalSearchButton title={node.title} context={projectName} variant="icon" />}
                {phoneNav ? null : isMobile && (closeFitsAsX || (talkOffered && !editingTitle && !node.is_note)) ? (
                    <IconButton data-close="icon" size="sm" onClick={() => selectNode(null)} label={t("Close detail panel")} icon={<X className="w-5 h-5" />} />
                ) : isMobile ? (
                    <Button
                        data-close="word"
                        size="sm"
                        variant="quiet"
                        onClick={() => selectNode(null)}
                        aria-label={t("Close detail panel")}
                        icon={<X className="w-5 h-5" aria-hidden="true" />}
                        className="shrink-0"
                    >
                        {t("Close")}
                    </Button>
                ) : (
                    <IconButton data-close="icon" size="sm" onClick={() => selectNode(null)} label={t("Close detail panel")} icon={<X className="w-4 h-4" />} />
                )}
                </div>
            </div>

            {/* Tabs */}
            <div className="flex border-b border-slate-200 dark:border-slate-700 flex-shrink-0 overflow-x-auto">
                <button data-tab="details"
                    onClick={() => setActiveTab('details')}
                    className={`flex items-center gap-2 shrink-0 px-4 py-2.5 text-sm font-medium border-b-2 transition whitespace-nowrap ${activeTab === 'details'
                        ? 'border-accent text-accent-fg'
                        : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                >
                    <Layers className="w-4 h-4" />
                    {t("Details")}
                </button>
                {/* One tab for what the topic tests you with: see it, edit it, make
                    more. No count on it: one number for two kinds of thing
                    (question sets, cards) means neither, and inside each
                    count stands where it means something (a set's questions,
                    the card list). */}
                <button data-tab="questions"
                    onClick={() => setActiveTab('questions')}
                    className={`flex items-center gap-2 shrink-0 px-4 py-2.5 text-sm font-medium border-b-2 transition whitespace-nowrap ${activeTab === 'questions'
                        ? 'border-accent text-accent-fg'
                        : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                >
                    <ListChecks className="w-4 h-4" />
                    {t("Questions and cards")}
                </button>
            </div>

            {/* Content */}
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                {activeTab === 'details' && (
                    <div className="flex-1 overflow-auto p-4 space-y-5">
                        {/* No Title field here — the header IS the title, editable
                            in place. Space on this panel is scarce; the same string
                            twice was the most expensive thing on it. */}

                        {/* The note a stopped creation leaves says what went
                            wrong; this is how to carry on from it. */}
                        {isNote && node.parent_id == null && isCreationNotice(node.title) && currentProjectId != null && (
                            <ContinueCreationNote projectId={currentProjectId} />
                        )}

                        {/* Overview (topics) / Material (notes) — the shared curriculum
                            text. Same markdown editor as My notes; this is what the
                            feed teaches and what ships on export. Read when
                            the topic opens; until then nothing, a centred
                            spinner after a moment, or the shared waiting card. */}
                        <div>
                            {textShown ? (
                                <MarkdownNotes
                                    key={`overview-${selectedNodeId}`}
                                    value={description}
                                    onChange={setDescription}
                                    onSave={handleDescriptionSave}
                                    locked={textLocked}
                                    label={isNote ? t("Material") : t("Overview")}
                                    icon={isNote ? FileText : BookOpen}
                                    badge="public"
                                    nodeId={selectedNodeId ?? undefined}
                                    surface={isNote ? 'material' : 'overview'}
                                    explainTitle={node?.title}
                                    placeholder={isNote
                                        ? t("Add the reading / material for this topic…")
                                        : t("Add an overview — what this covers and why…")}
                                />
                            ) : textError ? (
                                <LoadFailed
                                    compact
                                    title={t("Couldn't load this topic's text")}
                                    waiting={t("Waiting for this topic's text")}
                                    error={textError}
                                    onRetry={reloadText}
                                />
                            ) : textSlow ? (
                                <p role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500 dark:text-slate-400">
                                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> {t("Loading…")}
                                </p>
                            ) : null}
                        </div>

                        {/* A topic learned by sight: its photos, under the text
                            they illustrate. Draws nothing for any other topic. */}
                        {selectedNodeId != null && <TopicPhotosSection key={`photos-${selectedNodeId}`} nodeId={selectedNodeId} />}

                        {/* Status & Is Note */}
                        <div className="flex items-center gap-4 flex-wrap">
                            {isLeaf && !isNote && (
                                <div className="flex items-center gap-2">
                                    <span id="topic-status-label" className="text-sm text-secondary">{t("Status:")}</span>
                                    {/* In words, one list: four glyphs said nothing to a finger,
                                        which has no hover to read their names with. */}
                                    <Select
                                        fit
                                        typingOpens
                                        aria-labelledby="topic-status-label"
                                        value={shownStatus}
                                        onChange={value => handleStatusChange(value as typeof status)}
                                    >
                                        {TOPIC_STATUSES.filter(({ value }) => value !== 'not_started' || !hasOwnWork).map(({ value, label }) => (
                                            <option key={value} value={value}>{t(label)}</option>
                                        ))}
                                    </Select>
                                </div>
                            )}

                            {hasChildren && !isNote && (
                                <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                                    <span>{t("Progress:")}</span>
                                    <StatusBadge status={node.effectiveStatus || (node.progress?.percentage === 100 ? 'completed' : node.progress?.percentage ? 'in_progress' : 'not_started')} showLabel />
                                    <span>{percent(node.progress?.percentage || 0)}</span>
                                </div>
                            )}

                            {!holdsTopics && (
                                <div>
                                    <label className="flex items-center gap-2 text-sm">
                                        <Checkbox checked={isNote} onChange={handleIsNoteChange} disabled={insideNote} />
                                        <span className="flex items-center gap-1 text-slate-600 dark:text-slate-400">
                                            <FileText className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                                            {t("Reference material (doesn't affect progress)")}
                                        </span>
                                    </label>
                                    {insideNote && (
                                        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                                            {t('It sits inside reference material, so it stays reference material.')}
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* How long this topic (or everything under this section)
                            has taken, by the study clock. A note is material
                            read as part of its topic, so its time is the topic's. */}
                        {!isNote && selectedNodeId != null && <TopicStudyTime nodeId={selectedNodeId} />}

                        {/* A closed topic's kept lesson, to read again. An open
                            topic's Study page shows its parts in the stream. */}
                        {isLeaf && !isNote && selectedNodeId != null && currentProjectId != null
                            && (node.status === 'completed' || node.status === 'skipped') && (
                            <TopicLesson nodeId={selectedNodeId} projectId={currentProjectId} refreshKey={node.status} />
                        )}

                        {/* What the app thinks you know about this topic, and
                            the answers that say so. Work leaves only: a section's
                            knowledge is its topics'. */}
                        {isLeaf && !isNote && selectedNodeId != null && (
                            <TopicEvidence nodeId={selectedNodeId} refreshKey={node.status} />
                        )}

                        {/* Schedule Info Card */}
                        {hasSchedule && (
                            <div className={`rounded-lg border p-3 ${readyToProve
                                ? 'bg-accent/10 border-accent/30'
                                : showOverdue
                                ? 'bg-red-50 dark:bg-red-900/10 border-red-200 dark:border-red-800/40'
                                : isActive
                                    ? 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-800/40'
                                    : 'bg-slate-50 dark:bg-slate-900/40 border-slate-200/60 dark:border-slate-700/60'
                                }`}>
                                <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-sm">
                                    <div className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                        <Calendar className={`w-4 h-4 ${readyToProve ? 'text-accent-fg' : showOverdue ? 'text-red-500' : isActive ? 'text-emerald-500' : 'text-accent-fg'}`} />
                                        <span>{t("Schedule")}</span>
                                    </div>

                                    <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                        <span>{formatDateShort(node.scheduled_start!)} &mdash; {formatDateShort(node.scheduled_end!)}</span>
                                    </div>

                                    {isActive && !isOverdue && (
                                        <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                                            <Play className="w-3.5 h-3.5 shrink-0" />
                                            <span className="font-medium">{t("Active")}</span>
                                        </div>
                                    )}

                                    {showOverdue && (
                                        <div className="flex items-center gap-1.5 text-red-700 dark:text-red-300 whitespace-nowrap">
                                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                            <span className="font-medium">{t("Overdue")}</span>
                                        </div>
                                    )}

                                    {readyToProve && (
                                        <div className="flex items-center gap-1.5 text-accent-fg whitespace-nowrap">
                                            <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                            <span className="font-medium">{t("Ready to prove")}</span>
                                        </div>
                                    )}
                                </div>
                                {readyToProve && (
                                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                                        <p className="text-sm text-slate-600 dark:text-slate-300 min-w-0 flex-1 basis-48">
                                            {t("Its dates have passed, and you already know it: the mastery check closes it.")}
                                        </p>
                                        <Button
                                            variant="neutral"
                                            icon={<ShieldCheck className="w-4 h-4" aria-hidden="true" />}
                                            onClick={() => openMasteryCheck(node.id, node.title, currentProjectId)}
                                        >
                                            {t("Take the mastery check")}
                                        </Button>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* My notes — the learner's private markdown annotations.
                            Hidden on note-nodes: a note IS material, so private
                            sub-notes on it would be dead weight. */}
                        {!isNote && textShown && (
                            <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
                                <MarkdownNotes
                                    key={selectedNodeId}
                                    value={notes}
                                    onChange={handleNotesChange}
                                    onSave={handleNotesSave}
                                    locked={textLocked}
                                    label={t("My notes")}
                                    icon={PenLine}
                                    badge="private"
                                    nodeId={selectedNodeId ?? undefined}
                                    surface="notes"
                                    explainTitle={node?.title}
                                    placeholder={t("Your private notes — thoughts, questions, reminders…")}
                                />
                            </div>
                        )}

                        {/* Resources */}
                        <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
                            <ResourceList key={selectedNodeId} nodeId={selectedNodeId!} settled={textShown || !!textError} />
                        </div>
                    </div>
                )}

                {activeTab === 'questions' && (
                    <div className="flex-1 overflow-auto">
                        <StudyTools key={selectedNodeId} nodeId={selectedNodeId!} topicTitle={node.title} />
                    </div>
                )}
            </div>
        </div>
    );
}