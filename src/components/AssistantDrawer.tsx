import { Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { api, withModel } from '../api';
import { BreakProposals } from './breaks/BreakProposals';
import { useStore } from '../store';
import Markdown from './Markdown';
import { splitOpenTargets, splitDestinations, splitTutorActions, type Destination } from '../utils/tutorActions';
import { plainSettingWords, splitSettingChanges } from '../utils/assistantSettings';
import { modelLine, modelMarks, sameModel, type ModelIdentity, type ModelMark } from '../utils/modelNames';
import { inlineArrow, isRtl } from '../utils/direction';
import { splitChecks, splitWriteBlocks, untypedOfSend } from '../utils/assistantWrites';
import {
    CardProposals, CheckButtons, CompareCardAdd, CourseDraftProposals, ShortCourseProposals, LinkProposals, OutlineProposals, PracticeButton, ProjectChangeProposals,
    RememberProposals, ReportProposals, SaveProposals, TopicChangeProposals, WordListProposals, WrongProposals,
} from './AssistantProposals';
import { refreshAboutYou, useAboutYou } from '../utils/aboutYou';
import { CompareFootContext } from './CompareCard';
import { compareTopicIds, type CompareCardProposal } from '../utils/compareBlocks';
import { choicesLive, splitChoices } from '../utils/assistantChoices';
import { ChoiceButtons } from './AssistantChoices';
import { screenItems } from '../utils/itemReportStore';
import { answerRef } from '../utils/itemReports';
import ReportItem from './ui/ReportItem';
import { learnerPage } from '../utils/learnerPage';
import AttachMenu from './attachments/AttachMenu';
import AttachmentChips from './attachments/AttachmentChips';
import MessageAttachments from './attachments/MessageAttachments';
import AttachmentFigure from './attachments/AttachmentFigure';
import { ChatPhotoFigure } from './ChatPhoto';
import { useComposerAttachments, type ComposerFile } from '../hooks/useComposerAttachments';
import { ATTACH_MAX_FILES, isFileDrag, nextDragDepth, pastedFiles, splitImageMarkers, type AnswerSegment } from '../utils/attachments';
import { hasPhysicalKeyboard } from '../utils/platform';
import { stripCitationMarkers } from '../utils/citations';
import { failureText } from '../utils/failureText';
import { readableAnswer } from '../utils/answerText';
import { photoSegments } from '../utils/photoMarkers';
import { pieceCitations } from '../utils/citeMarks';
import { withoutPhotoDrafts } from '../utils/chatPhotos';
import { speakable } from '../utils/speakable';
import { createDeltaBatcher, createPaintCoalescer } from '../utils/paintCoalescer';
import { taskStateKey } from '../utils/taskList';
import SettingChanges from './SettingChanges';
import AssistantChanges, { adoptSaved, changesOf } from './AssistantChanges';
import AiActions from './AiActions';
import { AIStatus, ChatConversation, ChatConversationHit, ChatMessage, AiAction, ChatAttachment, ChatPhoto, Citation } from '../types';
import AssistantHeader from './AssistantHeader';
import AiDisclosure from './AiDisclosure';
import AIUnavailableNotice from './AIUnavailableNotice';
import { canStartWordList, isAIUsable, isAINotConnected } from '../utils/aiStatus';
import { modelSetHere } from '../refusedSettings';
import ConnectAIActions from './ConnectAIActions';
import CopyButton from './CopyButton';
import ChatTurnError from './ChatTurnError';
import ReasoningPanel from './ReasoningPanel';
import { splitTurnTimeline } from '../utils/turnTimeline';
import { useAutoGrow } from '../hooks/useAutoGrow';
import { anchorsView, newestStoredQuestion, storedCopyOf, useReadingScroll, type PlacedQuestion } from '../hooks/useReadingScroll';
import { useElementHeight } from '../hooks/useElementWidth';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { useTapGuard } from '../hooks/useTapGuard';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { holdReload } from '../utils/freshness';
import { AlertTriangle, ArrowDown, ArrowUpRight, History, Loader2, Paperclip, RefreshCw, RotateCcw, Search, Send, Square, SquarePen, Trash2, UserRound, X } from 'lucide-react';
import { DEFAULT_WIDTH, MIN_WIDTH } from './assistantPanel';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from './ui/Button';
import ActionLine from './ui/ActionLine';
import { FOCUS_RING } from './ui/vocabulary';
import { Chip } from './ui/Chip';
import { TextInput } from './ui/Field';
import { searchFieldEscape } from '../utils/escapeKey';
import { canMarkFoundWords, drawFoundBoxes, firstShown, FOUND_MAX, foundRanges, onlyFoundMarks, queryParts } from '../utils/foundWords';
import type { TFunction } from 'i18next';
import type { FailureFacts } from '../utils/failureCause';
import { k } from '../i18n';
import { uiLocale } from '../utils/locale';
import { serverText, storedError } from '../utils/serverText';
import ReadAloudButton from './ui/ReadAloudButton';
import { speechAvailable } from '../utils/readAloud';
import { questionHash } from '../utils/questionHash';
import OwnLine from './ui/OwnLine';
import { ConnectionLine } from './ConnectionLine';
import TalkBar from './talk/TalkBar';
import TalkButton from './talk/TalkButton';
import TalkLog from './talk/TalkLog';
import TalkNotice from './talk/TalkNotice';
import LostWords from './talk/LostWords';
import { askInTalk, clearTalkNotice, forgetPreparedIn, preparedSeen, takeTalkDraft, useTalk } from './talk/talk';
import { useAssistantCovered } from './talk/useAssistantCovered';
import { useTalkTopic } from './talk/useTalkWords';
import { useServerDown } from '../hooks/useServerDown';
import { isUnreached, serverDown } from '../utils/serverReach';

interface Props {
    open: boolean;
    onClose: () => void;
    /**
     * True when there is room to sit BESIDE the page instead of over it — the
     * app frame has already reserved `width` px on its right, so this panel must
     * not paint a backdrop or trap focus. On a phone it is false and the panel
     * behaves as a normal modal drawer.
     */
    docked: boolean;
    /** Panel width in px when docked (the learner can drag it). */
    width: number;
    onResize: (width: number) => void;
}

/** A resolved `[[open:…]]` target: the id came from the model, the title didn't. */
interface ResolvedTarget {
    id: number;
    projectId: number;
    title: string;
    projectName: string;
    status?: string;
    projectStatus?: string;
    kind?: 'topic' | 'section' | 'note' | 'stage';
}

/**
 * The three openers offered on an empty conversation. `k()` so the extractor
 * sees them from a table. Both halves are translated: the label AND what gets
 * sent, because what the learner reads on the button is what they are saying.
 */
/** Re-follows of a running turn after a dropped socket, and the pause per try. */
const MAX_REATTACH = 3;
const REATTACH_DELAY_MS = 1500;
/** How often an arriving answer is redrawn (see `setStreamed`). */
const STREAM_PAINT_MS = 80;
/** Below this much room the search field scrolls with the list, so a whole result shows. */
const PIN_FIELD_REM = 20;
/** This close to the end of the log counts as at it, while a talk writes there. */
const TALK_FOLLOWS_PX = 80;

const QUICK_PROMPTS = [
    k('What should I do today?'),
    k("Explain what I'm looking at"),
];
/** Offered only to a learner who is actually behind (see `behind` below). */
const BEHIND_PROMPT = k("I'm behind — what do I drop?");
const BEHIND_POINTS = 10;

/**
 * True when typing costs nothing — a real keyboard, not an on-screen one that
 * eats half the viewport the instant a field takes focus.
 */
function typingIsCheap(): boolean {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: fine)').matches;
}

/** The drawer's resolved labels, read by the Add card foot under a side-by-side pair. */
const CompareLabels = createContext<Record<number, ResolvedTarget>>({});

/** The least of a prepared change's foot that shows its button. */
const BUTTON_PX = 24;

function CompareFoot({ card, turnKey }: { card: CompareCardProposal; turnKey: string }) {
    return <CompareCardAdd card={card} labels={useContext(CompareLabels)} turnKey={turnKey} />;
}

/** The resolved targets of one assistant message, in the order it named them. */
function messageTargets(content: string, labels: Record<number, ResolvedTarget>): ResolvedTarget[] {
    if (!content.includes('[[')) return [];
    return splitOpenTargets(content).targets
        .map(t => labels[t.nodeId])
        .filter((t): t is ResolvedTarget => Boolean(t));
}

/** A stored time as an instant: SQLite writes UTC as `YYYY-MM-DD HH:MM:SS`, which `new Date` reads as local. */
const storedTime = (at: string) => new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(at) ? `${at.replace(' ', 'T')}Z` : at);

/** Local calendar day of a timestamp, as a stable `YYYY-M-D` key. */
function dayKey(iso: string): string {
    const d = storedTime(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * The label on a date blob: "Today" / "Yesterday" for the two days a learner
 * thinks of by name, a weekday inside the last week, an explicit date beyond it.
 *
 * All four branches follow the INTERFACE language, not the device's regional
 * settings (an `undefined` locale), so a Russian interface on an English
 * machine does not print "Today", "Yesterday" and "Tuesday" above Russian
 * chrome. Same rule `locale.ts` applies to every other date label in the app.
 *
 * No `timeZone` here on purpose, unlike the study-date labels: a chat message
 * is a real instant and these blobs mark the reader's own calendar days, which
 * is also what `dayKey` groups by.
 */
function dayLabel(iso: string, t: TFunction): string {
    const d = storedTime(iso);
    if (Number.isNaN(d.getTime())) return '';
    const today = new Date();
    const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((midnight(today) - midnight(d)) / 86_400_000);
    if (days === 0) return t("Today");
    if (days === 1) return t("Yesterday");
    if (days > 1 && days < 7) return d.toLocaleDateString(uiLocale(), { weekday: 'long' });
    return d.toLocaleDateString(uiLocale(), {
        day: 'numeric',
        month: 'long',
        ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
    });
}

/**
 * A centred date blob, the way every messaging app marks a new day. This
 * conversation is long-lived and global — without it, an answer from three weeks
 * ago and one from this morning are indistinguishable while scrolling back.
 */
function DateBlob({ iso }: { iso: string }) {
    const { t } = useTranslation();
    const label = dayLabel(iso, t);
    if (!label) return null;
    return (
        <div className="flex justify-center py-1">
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-700/70 text-2xs font-medium text-slate-500 dark:text-slate-300">
                {label}
            </span>
        </div>
    );
}

/**
 * Where a chat changed model: a centred line between two hairlines, above the
 * message it starts at (`modelMarks`). The name wraps and is never cut: two
 * models of one family differ in their last characters.
 */
function ModelMarkLine({ mark }: { mark: ModelMark }) {
    const { t } = useTranslation();
    // Isolated, so a model id keeps its own order inside a right-to-left line.
    const name = `\u2068${modelLine(mark.model)}\u2069`;
    return (
        <div data-model-mark={mark.kind} className="flex items-center gap-3 text-caption text-muted">
            <span aria-hidden="true" className="min-w-4 flex-1 border-t border-line" />
            <span className="min-w-0 max-w-[80%] text-center [overflow-wrap:anywhere]">
                {mark.kind === 'switched' ? t("Switched to {{model}}", { model: name }) : name}
            </span>
            <span aria-hidden="true" className="min-w-4 flex-1 border-t border-line" />
        </div>
    );
}

function TargetButtons({ targets, onOpen }: { targets: ResolvedTarget[]; onOpen: (t: ResolvedTarget) => void }) {
    if (targets.length === 0) return null;
    return (
        <div className="space-y-1.5">
            {targets.map(t => (
                <button
                    key={t.id}
                    type="button"
                    data-row="open-target"
                    onClick={() => onOpen(t)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2.5 min-h-11 rounded-xl border border-accent/40 bg-accent/5 hover:bg-accent/10 text-start transition"
                >
                    <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-800 dark:text-slate-100 truncate"><OwnLine>{t.title}</OwnLine></span>
                        <span className="block text-sm text-slate-500 dark:text-slate-400 truncate"><OwnLine>{t.projectName}</OwnLine></span>
                    </span>
                    <ArrowUpRight className="w-4 h-4 text-accent-fg shrink-0" aria-hidden="true" />
                </button>
            ))}
        </div>
    );
}

/**
 * The assistant's conversations, newest first: open one, or delete one. Each
 * row says when it was last used and, when it began on a topic, which — the
 * topic is a label, never a scope; the assistant reads where the learner is
 * from the page on every turn.
 */
function ConversationList({ conversations, currentId, disabled, onOpen, onDelete, search }: {
    conversations: ChatConversation[];
    currentId: number | null;
    disabled: boolean;
    onOpen: (c: ChatConversation, messageId?: number) => void;
    /** Resolves true once the conversation is deleted. */
    onDelete: (c: ChatConversation) => Promise<boolean>;
    search: ConversationSearch;
}) {
    const { t } = useTranslation();
    // The room the list scrolls in, read off the panel itself: a phone held
    // sideways, or a banner above, leaves too little to pin the field over
    // it, so there the field scrolls away and a whole result shows.
    const rootRef = useRef<HTMLDivElement>(null);
    // Read when the hook measures, after the list is drawn: the scroller.
    const scrollerRef = useMemo(() => ({ get current() { return rootRef.current?.parentElement ?? null; } }), []);
    const room = useElementHeight(scrollerRef);
    const rootPx = useRootFontSize();
    const pinField = room === 0 || room >= PIN_FIELD_REM * rootPx;
    // The one row asking "delete this?", if any.
    const [askingId, setAskingId] = useState<number | null>(null);
    const onAsk = useCallback((c: ChatConversation, ask: boolean) => {
        setAskingId(prev => (ask ? c.id : prev === c.id ? null : prev));
    }, []);
    // The row whose Delete was pressed and is waiting on the server. While it
    // is on the list it keeps its question through a reply starting or a
    // search that still finds it. A search that hides it unmounts the
    // question; focus is in the field then, so nothing moves, and askingId
    // brings the question back with the row if the delete failed.
    const [deletingId, setDeletingId] = useState<number | null>(null);
    const deleteOne = useCallback(async (c: ChatConversation) => {
        setDeletingId(c.id);
        try { return await onDelete(c); } finally { setDeletingId(prev => (prev === c.id ? null : prev)); }
    }, [onDelete]);
    // A reply starting greys the list: the question goes, never to come back
    // by itself when the reply ends. One already answered stays.
    useEffect(() => {
        if (disabled) setAskingId(prev => (prev === deletingId ? prev : null));
    }, [disabled, deletingId]);
    // Nothing to search yet: no field. Still inside rootRef: the list mounts
    // empty while the conversations load, and the height hook measures once.
    if (conversations.length === 0) {
        return <div ref={rootRef}><p className="px-3 text-sm text-slate-500 dark:text-slate-400">{t("No conversations yet.")}</p></div>;
    }
    const q = search.query.trim();
    // Waiting for the answer to these words. The last answer stays while a
    // newer one runs, dimmed after a moment, so typing never blanks it.
    const pending = Boolean(q) && !search.failed && search.found?.q !== q;
    const results = Boolean(q) && !search.failed && search.found != null;
    const rows: (ChatConversation | ChatConversationHit)[] = results ? search.found!.rows : conversations;
    let body: React.ReactNode;
    if (results && rows.length === 0) {
        // Names the words that found nothing: newer ones may still be running.
        body = (
            <p className={`px-3 text-sm text-slate-500 dark:text-slate-400 transition-opacity ${pending ? 'opacity-50 delay-300' : ''}`}>
                {t("No conversation mentions “{{query}}”.", { query: search.found!.q })}
            </p>
        );
    } else {
        // Before the first answer the list on screen is not an answer at all:
        // a quick search simply replaces it, a slow one fades it out after a
        // moment and says it is searching, rather than showing unrelated rows.
        const first = pending && !results;
        body = (
            <div className="relative">
                <ul
                    className={`space-y-1 transition-opacity ${first ? 'opacity-0 delay-300 pointer-events-none' : pending ? 'opacity-50 delay-300' : ''}`}
                    aria-busy={pending || undefined}
                    aria-label={results ? t("Conversations found") : t("Conversations")}
                >
                    {rows.map(c => (
                        <ConversationRow
                            key={c.id}
                            c={c}
                            current={c.id === currentId}
                            disabled={disabled}
                            asking={askingId === c.id && (deletingId === c.id || (!results && !disabled))}
                            onAsk={onAsk}
                            onOpen={onOpen}
                            onDelete={results && deletingId !== c.id ? null : deleteOne}
                        />
                    ))}
                </ul>
                {first && (
                    <p className="absolute inset-x-0 top-0 px-3 text-sm text-slate-500 dark:text-slate-400 animate-[fade-in_0.2s_ease-out_0.3s_both]">
                        {t("Searching…")}
                    </p>
                )}
            </div>
        );
    }
    return (
        <div ref={rootRef} className="space-y-2">
            {/* Stays in view over a long list of results, while the panel is
                tall enough that it leaves room for them. */}
            <div className={`${pinField ? 'sticky -top-4 z-10' : ''} -mx-4 -mt-4 px-4 pt-4 pb-2 bg-white dark:bg-slate-800`}>
                <TextInput
                    type="search"
                    value={search.query}
                    onChange={e => search.setQuery(e.target.value)}
                    // Escape takes the text back first; only an empty field
                    // lets it close the panel.
                    onKeyDown={e => {
                        if (!searchFieldEscape({ key: e.key, isComposing: e.nativeEvent.isComposing, query: search.query, sheet: false })) return;
                        e.preventDefault();
                        e.stopPropagation();
                        search.setQuery('');
                    }}
                    placeholder={t("Search conversations")}
                    aria-label={t("Search conversations")}
                    icon={pending
                        ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        : <Search className="w-4 h-4" aria-hidden="true" />}
                />
            </div>
            <div className="sr-only" aria-live="polite">
                {results && !pending ? t("{{count}} conversations found", { count: rows.length }) : ''}
            </div>
            {q && search.failed && (
                // The server's words are for the log, not the learner. The
                // whole list stays under it, so nothing is out of reach.
                <div role="alert" className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/25 text-sm">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" aria-hidden="true" />
                    <div className="flex-1 min-w-0 space-y-1.5">
                        <p className="text-slate-900 dark:text-white">{t("The search didn’t work. All your conversations are below.")}</p>
                        <Button size="sm" onClick={search.retry} icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}>
                            {t("Try again")}
                        </Button>
                    </div>
                </div>
            )}
            {body}
        </div>
    );
}

/** The search's state, held by the drawer so it outlives a trip into a result. */
interface ConversationSearch {
    query: string;
    setQuery: (q: string) => void;
    /** The answer to the last query that came back. */
    found: { q: string; rows: ChatConversationHit[] } | null;
    /** The last query failed twice; `retry` asks again. */
    failed: boolean;
    retry: () => void;
}

/** A snippet with its matched words marked. */
function MarkedSnippet({ text, ranges }: { text: string; ranges: [number, number][] }) {
    const parts: React.ReactNode[] = [];
    let at = 0;
    for (const [a, b] of ranges) {
        if (a < at || b > text.length) continue;
        if (a > at) parts.push(text.slice(at, a));
        // The app's search mark (SearchBar), not the accent: the accent already
        // marks the open conversation's row.
        parts.push(<mark key={a} className="rounded-sm bg-yellow-200 dark:bg-yellow-800/60 text-yellow-900 dark:text-yellow-100">{text.slice(a, b)}</mark>);
        at = b;
    }
    parts.push(text.slice(at));
    return <>{parts}</>;
}

/**
 * The row's own "are you sure?", asked where the trash button was pressed.
 * A dialog in the middle of the screen sent the eyes and the pointer across
 * the whole window and back for every chat tidied away, which on a wide
 * screen with the panel docked at the edge is most of the screen.
 *
 * Cancel (X) takes the trash button's exact place and the red Delete sits
 * beside it, so a double click on the trash lands on Cancel, never on Delete.
 * Escape, a press anywhere else, or focus moving out of the row answers no.
 * The row has no fill of its own: the X's grey hover on a pink row read as
 * a smudge, and the red question with the red button already mark it.
 */
function ConversationDeleteAsk({ c, onDelete, onCancel }: {
    c: ChatConversation;
    /** Resolves true once the conversation is deleted. */
    onDelete: () => Promise<boolean>;
    onCancel: (refocus: boolean) => void;
}) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    // One press, one delete: the button spins until the server answers.
    const [busy, setBusy] = useState(false);
    // Once Delete is pressed the answer is given: nothing takes it back
    // while the server works, so the row never reads "no" and then goes.
    const busyRef = useRef(false);
    const cancelRef = useRef<HTMLButtonElement>(null);
    // The safe answer holds focus, so Enter right after the trash keeps the
    // chat; and again after a delete that failed (a toast says why), when
    // the question is still here and both buttons work again.
    // A late failure after the learner moved on (typing in the composer)
    // leaves their focus where it is.
    useEffect(() => {
        if (busy) return;
        const at = document.activeElement;
        if (!at || at === document.body || ref.current?.contains(at)) cancelRef.current?.focus();
    }, [busy]);
    const nearRef = useRef<HTMLElement | null>(null);
    // Where the last press began. A press that starts on the question and
    // ends elsewhere (selecting its text, a slipped finger) is not a no.
    const downInside = useRef(false);
    // Unmounted while busy = deleted. Runs after the row has left the page,
    // so focus that was on its buttons is on the page by now.
    useEffect(() => () => {
        const lost = !document.activeElement || document.activeElement === document.body;
        if (busyRef.current && lost) nearRef.current?.focus();
    }, []);
    useEffect(() => {
        const onDown = (e: PointerEvent) => {
            downInside.current = !!ref.current?.contains(e.target as Node);
        };
        // A press released outside the row answers no. Not blur: a tap on
        // Safari does not focus the button it presses. Not pointerdown: a
        // finger starting to scroll the list is not an answer (a scroll ends
        // in pointercancel, never pointerup). Not click: iOS Safari sends no
        // click to the page for a tap on plain text.
        const onUp = (e: PointerEvent) => {
            if (busyRef.current || downInside.current || ref.current?.contains(e.target as Node)) return;
            onCancel(false);
        };
        // Escape answers this question first, wherever focus is (a press on
        // the question's text leaves it on the page), and the panel stays.
        const onKey = (e: KeyboardEvent) => {
            downInside.current = false;
            if (e.key !== 'Escape' || e.isComposing) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (!busyRef.current) onCancel(true);
        };
        document.addEventListener('pointerdown', onDown, true);
        document.addEventListener('pointerup', onUp, true);
        document.addEventListener('keydown', onKey, true);
        return () => {
            document.removeEventListener('pointerdown', onDown, true);
            document.removeEventListener('pointerup', onUp, true);
            document.removeEventListener('keydown', onKey, true);
        };
    }, [onCancel]);
    // Focus leaving the row answers no. A blur to nowhere is the press
    // rule's to answer, and so is focus landing on a box the row sits in
    // during a press on the question (Chrome focuses the list's scroller);
    // Shift+Tab onto that scroller still answers no.
    const onBlur = (e: React.FocusEvent) => {
        const next = e.relatedTarget as Node | null;
        const row = ref.current;
        if (busyRef.current || !next || !row || row.contains(next)) return;
        if (downInside.current && next.contains(row)) return;
        onCancel(false);
    };
    return (
        <div
            ref={ref}
            role="group"
            aria-label={c.title}
            data-row="conversation-delete"
            className="flex-1 min-w-0 flex items-center gap-1"
        >
            <div className="flex-1 min-w-0 ps-3 py-2" role="alert">
                <span className="block text-sm font-medium text-red-800 dark:text-red-200">{t("Delete this conversation?")}</span>
                <span className="block text-xs text-red-700 dark:text-red-300">{t("This cannot be undone.")}</span>
            </div>
            <IconButton
                variant="confirmDanger"
                onBlur={onBlur}
                busy={busy}
                onClick={() => {
                    busyRef.current = true;
                    setBusy(true);
                    // The row is about to go, and focus with it: the
                    // conversation after it (or before, for the last) takes it.
                    const li = ref.current?.closest('li');
                    nearRef.current = (li?.nextElementSibling ?? li?.previousElementSibling)
                        ?.querySelector<HTMLElement>('[data-row="conversation"]') ?? null;
                    void onDelete().then(gone => {
                        // Gone: stay busy until the row unmounts. Not gone:
                        // a toast says why, and the question stays.
                        if (!gone) { busyRef.current = false; setBusy(false); }
                    });
                }}
                label={t("Delete conversation “{{title}}”", { title: c.title })}
                title={t("Delete")}
                icon={<Trash2 className="w-4 h-4" />}
            />
            <IconButton
                ref={cancelRef}
                onBlur={onBlur}
                disabled={busy}
                onClick={() => onCancel(true)}
                label={t("Cancel")}
                title={t("Cancel")}
                icon={<X className="w-4 h-4" />}
            />
        </div>
    );
}

/** One conversation in the list, or in a search's answer with the words that matched. */
function ConversationRow({ c, current, disabled, asking, onAsk, onOpen, onDelete }: {
    c: ChatConversation | ChatConversationHit;
    current: boolean;
    disabled: boolean;
    /** This row is asking whether to delete it. */
    asking: boolean;
    /** Start (true) or end (false) that question; one row asks at a time. */
    onAsk: (c: ChatConversation, ask: boolean) => void;
    onOpen: (c: ChatConversation, messageId?: number) => void;
    /** Null in a search's answer: a result is for finding, the list is for tidying. */
    onDelete: ((c: ChatConversation) => Promise<boolean>) | null;
}) {
    const { t } = useTranslation();
    const match = 'match' in c ? c.match : null;
    const trashRef = useRef<HTMLButtonElement>(null);
    const refocusTrash = useRef(false);
    useEffect(() => {
        if (!asking && refocusTrash.current) {
            refocusTrash.current = false;
            trashRef.current?.focus();
        }
    }, [asking]);
    const cancel = useCallback((refocus: boolean) => {
        refocusTrash.current = refocus;
        onAsk(c, false);
    }, [c, onAsk]);
    if (asking && onDelete) {
        return (
            <li className="flex items-center">
                <ConversationDeleteAsk c={c} onDelete={() => onDelete(c)} onCancel={cancel} />
            </li>
        );
    }
    return (
        <li className="group flex items-center gap-1">
            <button
                type="button"
                data-row="conversation"
                onClick={() => onOpen(c, match?.messageId)}
                disabled={disabled}
                aria-current={current ? 'true' : undefined}
                className={`flex-1 min-w-0 text-start px-3 py-2 min-h-11 rounded-xl transition disabled:opacity-50 ${current
                    ? 'bg-accent/10 text-slate-900 dark:text-slate-100'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-700/60 text-slate-700 dark:text-slate-200'}`}
            >
                <span className="block text-sm font-medium truncate">{c.title || t("Untitled conversation")}</span>
                {match?.snippet && (
                    <span className="block mt-0.5 text-sm text-slate-600 dark:text-slate-300 line-clamp-2 break-words">
                        <MarkedSnippet text={match.snippet} ranges={match.ranges} />
                    </span>
                )}
                <span className="block text-xs text-slate-500 dark:text-slate-400 truncate">
                    {/* The topic, unless the title already is it (a
                        tutor conversation filed by the migration). */}
                    {[dayLabel(c.updatedAt, t), c.nodeTitle !== c.title ? c.nodeTitle : null].filter(Boolean).join(' · ')}
                </span>
            </button>
            {onDelete && (
                <IconButton
                    ref={trashRef}
                    onClick={() => onAsk(c, true)}
                    disabled={disabled}
                    label={t("Delete conversation “{{title}}”", { title: c.title })}
                    title={t("Delete conversation")}
                    icon={<Trash2 className="w-4 h-4" />}
                />
            )}
        </li>
    );
}

/** Where an answer offered to take the learner. Pressed, never automatic. */
function DestinationButtons({ destinations, onGo }: { destinations: Destination[]; onGo: (d: Destination) => void }) {
    const { t: tr } = useTranslation();
    if (destinations.length === 0) return null;
    return (
        <div className="flex flex-wrap gap-1.5">
            {destinations.map(d => (
                <Button key={d.key} onClick={() => onGo(d)} trailing={<ArrowUpRight className="w-4 h-4 text-accent-fg shrink-0" aria-hidden="true" />}>
                    {tr(d.label)}
                </Button>
            ))}
        </div>
    );
}

/**
 * The assistant: the app's one chat, reachable from every screen.
 *
 * It sees the cross-project snapshot plus where the learner is standing, and
 * with a topic open, that topic's whole context — so it plans ("what should I
 * do today", "I'm two weeks behind, what do I drop"), answers "what is this on
 * screen", and teaches the topic, without being told which. It is the only
 * chat surface: a second one per topic would hold a second memory of the same
 * topic and a second copy of all of this code.
 *
 * It keeps a LIST of conversations (server/chatConversations.js): New chat
 * starts one, the list opens or deletes one, and it opens on the newest.
 *
 * Its only structured output is `[[open:projectId:nodeId]]`, rendered as a
 * button. Resolution is the whole safety story: the ids are looked up through
 * POST /api/nodes/labels and the button carries the title the DATABASE returns,
 * so a model that invents an id produces no button rather than a plausible one
 * (see src/utils/tutorActions.ts).
 *
 * Voice — realtime STT/TTS, and a small-model-answers-while-a-big-model-
 * researches tier — is deliberately NOT here. It is its own infrastructure
 * project (local Whisper + TTS + a two-tier router), and on a single-GPU box it
 * would be a second heavy model running alongside the chat model. See ROADMAP.md.
 */
export default function AssistantDrawer({ open, onClose, docked, width, onResize }: Props) {
    const { t: tr } = useTranslation();
    const navigate = useAppNavigate();
    const view = useStore(s => s.view);
    const currentProjectId = useStore(s => s.currentProjectId);
    const selectedNodeId = useStore(s => s.selectedNodeId);
    // On the feed there is no selected node — the card in view stands in for it.
    const feedFocusItemId = useStore(s => s.feedFocusItemId);
    const openProjectNode = useStore(s => s.openProjectNode);
    const addToast = useStore(s => s.addToast);
    // The speaker button draws only when the browser can speak too, and the
    // Copy button's edge follows whether it did.
    const readAloudOn = useStore(s => s.a11y.readAloud) && speechAvailable();
    const assistantPrefill = useStore(s => s.assistantPrefill);
    const consumeAssistantPrefill = useStore(s => s.consumeAssistantPrefill);
    // The live background-task list (the TaskDock's own feed).
    // The steps of the assistant's own turns, not the list: that is a new array
    // up to four times a second while any model writes.
    const chatTasks = useStore(s => taskStateKey(s.aiTasks, 'today_chat'));
    const chatTaskRunning = useStore(s => s.aiTasks.some(t => t.kind === 'today_chat' && (t.status === 'running' || t.status === 'queued')));

    const [messages, setMessages] = useState<ChatMessage[]>([]);
    /**
     * The conversation on screen; null is a new chat that has not been sent
     * yet (the server makes it with the first question). Mirrored in a ref for
     * the async continuations, which must not read the value their closure
     * captured — and written to both at once by `switchTo`, so a history load
     * started right after a switch already sees the new id.
     */
    const [conversationId, setConversationId] = useState<number | null>(null);
    const conversationIdRef = useRef<number | null>(null);
    /** Set once anything has chosen a conversation, so the first-open load does not override it. */
    const chosenRef = useRef(false);
    /** What a send would join has not been read: set while the panel's first conversation, or a picked one, is on its way, and left set when that first read fails. A read, a send that is answered or any switch of conversation clears it (a pick sets it again). */
    const unreadRef = useRef(false);
    /** The newest pick from the list; a send ends it too. A read that fails after that puts nothing back. */
    const pickRef = useRef(0);
    const switchTo = useCallback((id: number | null) => {
        conversationIdRef.current = id;
        chosenRef.current = true;
        unreadRef.current = false;
        setConversationId(id);
    }, []);
    const [conversations, setConversations] = useState<ChatConversation[]>([]);
    const [showList, setShowList] = useState(false);
    const refreshList = useCallback(() => {
        api.getConversations().then(setConversations).catch(() => { /* the list keeps what it had */ });
    }, []);
    // Searching the list. The words stay while a found conversation is open,
    // so the list comes back with the same answer; a query is sent once the
    // learner pauses, and a newer one cancels the one in flight.
    const [searchQuery, setSearchQuery] = useState('');
    const [searchFound, setSearchFound] = useState<{ q: string; rows: ChatConversationHit[] } | null>(null);
    /** The words whose search failed twice in a row; Try again bumps `searchAttempt`. */
    const [searchFailedQ, setSearchFailedQ] = useState<string | null>(null);
    const [searchAttempt, setSearchAttempt] = useState(0);
    useEffect(() => {
        const q = searchQuery.trim();
        if (!q) { setSearchFound(null); setSearchFailedQ(null); return; }
        if (!showList) return;
        const ctrl = new AbortController();
        // One quiet second try: a library busy for a moment (a backup, a sync)
        // answers the next request.
        const ask = (tries: number): Promise<void> => api.searchConversations(q, ctrl.signal)
            .then(rows => { setSearchFound({ q, rows }); setSearchFailedQ(null); })
            .catch(() => {
                if (ctrl.signal.aborted) return;
                if (tries > 1) return new Promise<void>(r => setTimeout(r, 600)).then(() => (ctrl.signal.aborted ? undefined : ask(tries - 1)));
                setSearchFailedQ(q);
            });
        const timer = setTimeout(() => { void ask(2); }, 200);
        return () => { clearTimeout(timer); ctrl.abort(); };
    }, [searchQuery, showList, searchAttempt]);
    /** The message a search result opens at, until the conversation is on screen. */
    const jumpToRef = useRef<number | null>(null);
    /** The message just jumped to, marked for a moment so the eye finds it. */
    /** The searched words (folded) marked in the conversation a search opened, until it is left or a question is sent. */
    const [foundWords, setFoundWords] = useState<string[] | null>(null);
    // Whether "I'm behind" is offered: only when an active project's plan is at
    // least BEHIND_POINTS ahead of where the learner is, read off the schedule
    // overview's own pace (drift = expected − actual, in points).
    const [behind, setBehind] = useState(false);
    useEffect(() => {
        if (!open || messages.length > 0) return;
        let live = true;
        api.getScheduleOverview()
            .then(o => {
                if (live) setBehind(o.projects.some(p => (p.status ?? 'active') === 'active' && (p.pace?.drift ?? 0) >= BEHIND_POINTS));
            })
            .catch(() => { if (live) setBehind(false); });
        return () => { live = false; };
    }, [open, messages.length]);
    const [input, setInput] = useState('');
    // The box's text as last drawn, read where the textarea may be gone (the
    // drawer closed while a turn was out): an absent box is not an empty one.
    const inputNow = useRef(input);
    inputNow.current = input;
    // Text in the composer the learner did not type: what they pasted or
    // dropped, and what a screen filled in. Sent with the message so the
    // server never offers those words back as theirs (server/rememberLine.js).
    // Emptied with the composer.
    const untypedRef = useRef<string[]>([]);
    const noteUntyped = (text: string | undefined) => {
        // Past the server's 20 spans the whole message counts as not typed
        // (routes/chat.js), so nothing here is ever dropped.
        if (text?.trim()) untypedRef.current = [...untypedRef.current, text];
    };
    // Files attached in the composer, uploaded as they are picked
    // (hooks/useComposerAttachments.ts); a send takes the ones that are ready.
    const composer = useComposerAttachments();
    const composerRef = useRef(composer);
    composerRef.current = composer;
    // A file dragged over the panel: the whole panel is the drop target, with
    // a count because a drag over a CHILD fires `dragleave` on the parent.
    const [dragging, setDragging] = useState(false);
    const dragDepth = useRef(0);
    // The last turn that failed to send, shown inline above the composer with a
    // retry. Cleared on the next send, on retry, or when dismissed. `keptIn`
    // says where the question went: the composer, or the transcript as its own
    // bubble (a task that settled while unwatched). The card does not say it;
    // the learner sees it there.
    // `picked`: the turn was an answer pressed under a question, so Try again
    // sends it the same way and leaves the composer's draft and files alone.
    // `noModel`: the turn was refused because no model is connected (the
    // server's own flag on the failure, server/tasks.js finalSentence). The
    // card shows its connect buttons only while the status still says nothing
    // is connected (`noModelCard`); the flag alone says which failure it was.
    // `files`: the attachments of a question kept in the transcript, which
    // never went back to the composer, so Try again sends them again.
    // `stopped`: the card of a turn the app stopped under (a kept record), raised
    // only while its question is the conversation's unanswered last message.
    const [turnError, setTurnError] = useState<{ message: string; failure?: FailureFacts | null; text: string; keptIn?: 'composer' | 'chat' | 'choices'; picked?: boolean; files?: ComposerFile[]; noModel?: boolean; stopped?: boolean; untyped?: string[]; unreached?: boolean } | null>(null);
    // For a history load, which replaces the log: the question kept beside
    // this card has no stored row, so the load puts it back under the rows.
    const turnErrorRef = useRef(turnError);
    turnErrorRef.current = turnError;
    // What Try again sends with the question: a question kept in the transcript
    // takes its own files, or none (a followed turn's card names none), never
    // the composer's; one that went back to the composer is sent from there.
    const retryFiles = turnError ? turnError.files ?? (turnError.keptIn === 'chat' ? [] : undefined) : undefined;
    const [streaming, setStreaming] = useState(false);
    const down = useServerDown();
    const [streamed, setStreamedNow] = useState('');
    // The arriving answer is drawn as one markdown document, parsed whole on
    // every render. One render per chunk kept the page's main thread busy for
    // most of every answer; the text now catches up at most every
    // STREAM_PAINT_MS, and a reset ('') still lands at once.
    const [streamPaint] = useState(() => createPaintCoalescer(setStreamedNow, STREAM_PAINT_MS));
    const setStreamed = streamPaint.push;
    useEffect(() => () => streamPaint.cancel(), [streamPaint]);
    // A finished answer, said once by a screen reader. The conversation itself
    // is a log that does not speak: a live region over a streaming reply read
    // out every few words as they arrived.
    // Said where a finished answer is put into the list, and only there: a
    // stream that ends with nothing new (Stop before a word, a dropped socket,
    // a failure) has no answer to read, and the previous one is not repeated.
    const [spoken, setSpoken] = useState('');
    const say = useCallback((content: string) => {
        const { text, cut } = speakable(readableAnswer(content));
        setSpoken(cut ? `${text} ${tr("The answer goes on in the conversation.")}` : text);
    }, [tr]);
    // Whether the assistant may look something up, read for the line under the
    // composer and for nothing else: the decision is the model's, taken
    // mid-answer, and the permission is the Settings switch.
    const webEnabled = useStore(s => s.aiWebSearch);
    /** What the turn is doing before the model starts ("Searching the web…"). */
    const [note, setNote] = useState('');
    /**
     * The lookups the streaming turn is running, replaced whole on each frame.
     *
     * Mirrored in a ref because `send` is a useCallback that does not list it:
     * the version of `send` running a turn captured the value `actions` had
     * when the turn STARTED, which is the empty list, so reading the state
     * there attached nothing to the finished message and every row vanished the
     * instant the answer arrived. The ref is the same object the rows were
     * drawn from; the state is only what makes React redraw them.
     */
    const [actions, setActions] = useState<AiAction[]>([]);
    const actionsRef = useRef<AiAction[]>([]);
    const trackActions = useCallback((next: AiAction[]) => {
        actionsRef.current = next;
        setActions(next);
        adoptSaved(next);
    }, []);
    // The id the in-flight turn is accumulating under. Allocated when the turn
    // starts, so its reasoning has somewhere to live before there is a message,
    // and reused as the final assistant row's key — the panel the learner
    // opened mid-answer is the same panel afterwards, not a new one.
    const [streamingId, setStreamingId] = useState<number | null>(null);
    const streamingIdRef = useRef<number | null>(null);
    streamingIdRef.current = streamingId;
    // Accumulated reasoning text per assistant message id. Filled live from the
    // stream and rebuilt from the persisted traces on every history load, so a
    // past turn's panel survives a reload and reaches a second device.
    const [reasoningByMsg, setReasoningByMsg] = useState<Record<number, string>>({});
    // The trace arrives a word at a time too, and is drawn at the answer's pace.
    const [reasoningPaint] = useState(() => createDeltaBatcher(
        (id, text) => setReasoningByMsg(prev => ({ ...prev, [id]: (prev[id] || '') + text })), STREAM_PAINT_MS));
    useEffect(() => () => reasoningPaint.cancel(), [reasoningPaint]);
    // Explicit open/closed per message. Opens itself while a turn is reasoning
    // and closes itself once there is an answer to read — unless the learner
    // has touched it, in which case their choice stands.
    const [reasoningOpen, setReasoningOpen] = useState<Record<number, boolean>>({});
    const userToggledReasoningRef = useRef<Set<number>>(new Set());
    const contentStartedRef = useRef(false);
    const [loadingHistory, setLoadingHistory] = useState(false);
    /** nodeId → the row the DATABASE returned for it. Unresolved ids stay absent. */
    const [labels, setLabels] = useState<Record<number, ResolvedTarget>>({});
    // Add card under a side-by-side pair, one function per turn for the
    // drawer's life: a new one would redraw each settled card. The labels
    // reach the foot through CompareLabels, so a resolved name redraws only
    // the foot.
    const compareFoots = useRef(new Map<string, (card: CompareCardProposal) => ReactNode>()).current;
    const compareFootFor = (turnKey: string) => {
        let foot = compareFoots.get(turnKey);
        if (!foot) {
            foot = card => <CompareFoot card={card} turnKey={turnKey} />;
            compareFoots.set(turnKey, foot);
        }
        return foot;
    };
    /** Which model is answering, and whether it can be reached at all. */
    const [status, setStatus] = useState<AIStatus | null>(null);
    /** The model a message sent now goes to, for async code that must read it late. */
    const chatModelRef = useRef<ModelIdentity | null>(null);
    chatModelRef.current = status?.chatModel ?? null;
    /** Until the first check ends: a later one that fails must not move the title. */
    const [statusLoading, setStatusLoading] = useState(true);
    /** The last check got no answer: the name stays, and its dot stops vouching for it. */
    const [statusStale, setStatusStale] = useState(false);
    /** Any check is on its way: a question that sends itself waits for what it says. */
    const [checking, setChecking] = useState(false);

    const abortRef = useRef<AbortController | null>(null);
    /** The task the panel is showing live, sent or followed — what Stop cancels. */
    const liveTaskRef = useRef<string | null>(null);
    /** A turn was stopped after it had said something: offer to continue it. */
    const [stoppedPartial, setStoppedPartial] = useState(false);
    // Synthetic optimistic id → the row the server actually wrote, so an
    // in-session visual repair can be persisted (see persistRepair).
    const dbIdRef = useRef<Map<number, number>>(new Map());
    // Latest messages, read outside the render cycle by persistRepair.
    const messagesRef = useRef<ChatMessage[]>([]);
    const inputRef = useAutoGrow(input, { rows: 5 });
    // A sent question goes to the top of the log and its answer is written
    // under it; the log never moves while a reply arrives.
    const [scroll, moreBelow] = useReadingScroll<HTMLDivElement>();
    /** Ids already sent to /api/nodes/labels, so re-renders don't re-ask. */
    const askedRef = useRef<Set<number>>(new Set());
    /**
     * Assistant turns generated in THIS session. Two things key off it and both
     * would be wrong for a message re-read from history: a `[[set:…]]` change is
     * applied once, when the answer arrives, never again on reopen; and an
     * expensive widget build starts on its own only for an answer the learner is
     * waiting on.
     */
    const freshIdsRef = useRef<Set<number>>(new Set());
    /** Task ids this panel has already followed (or started itself). */
    const attachedRef = useRef<Set<string>>(new Set());
    /** Turns whose conversation the reader left before following began: they
     *  are followed when that conversation is opened, never by leaving
     *  the one the reader chose. */
    const leftRef = useRef<Set<string>>(new Set());
    /** Counts released ids: the follow effect runs again on it, since a task
     *  whose stream dropped may not change for a long time. */
    const [released, setReleased] = useState(0);
    const releaseTask = useCallback((id: string) => {
        attachedRef.current.delete(id);
        // Its stream dropped, and the reader opened another conversation in
        // the pause: that one stays.
        const home = useStore.getState().aiTasks.find(t => t.id === id)?.meta?.conversationId;
        if (typeof home === 'number' && home !== conversationIdRef.current) leftRef.current.add(id);
        setReleased(n => n + 1);
    }, []);
    /** Re-follows after a dropped socket, per task id (bounded by MAX_REATTACH). */
    const reattachTriesRef = useRef<Map<string, number>>(new Map());
    /** `open` for async continuations, which must not see the value their effect captured. */
    const openRef = useRef(open);
    openRef.current = open;
    // Bubbles spliced into the transcript for a question whose row the server
    // dropped (a failed background turn), synthetic id → text. Sending that
    // same text again — the retry button above all — must retire the splice,
    // or the question appears twice: the kept bubble AND the new send's own
    // optimistic bubble, identical, one under the other.
    const splicedUserIdsRef = useRef<Map<number, string>>(new Map());

    // History loads on first open and stays — the conversation is global and
    // long-lived, so re-fetching on every open would flash an empty panel.
    //
    // The latch is a ref, NOT `messages.length === 0`. Keyed on the message
    // count, "have we loaded yet?" and "did the load return anything?" are the
    // same question, so an empty conversation (a first run, or after Clear)
    // would loop: load ends, count is still 0, the effect's own deps change, it
    // fires again, for as long as the panel stays open. A failed request would
    // loop identically.
    /**
     * Pull a conversation from the server and rebuild the reasoning traces
     * with it — the one on screen unless told which.
     *
     * A trace is stored on the message (`chat_messages.reasoning`), so the
     * panels are not a property of the session that watched the turn happen:
     * they reload, and they reach the other device. This is also what settles a
     * reattached turn — the optimistic ids the drawer assigns are negative, and
     * only the server knows the real ones.
     *
     * Resolves null, and changes nothing, when another conversation was opened
     * while it was in flight: that one owns the panel now. A conversation that
     * is gone (404: deleted elsewhere, or dropped with the failed first turn
     * that made it) leaves a new chat and resolves its empty list, so a failure
     * card the caller raises still shows.
     *
     * Two loads of one conversation can overlap (a change heard on the feed
     * while the turn's own reload is in flight) and answer out of order. An
     * answer older than one already on screen is not applied, and the caller
     * gets the rows on screen instead: a failed turn asks them whether its
     * question is still there, and an older snapshot can answer no. A send
     * outdates every load in flight the same way (see `send`).
     */
    const loadSeqRef = useRef(0);
    const shownLoadRef = useRef(0);
    const loadsInFlightRef = useRef(0);
    /**
     * A turn whose socket dropped after the server took it on (see `send`).
     * Its answer is read back from history, and whichever load shows it first
     * marks it fresh — before it renders, or the first render would only state
     * its setting change instead of applying it. Only a row newer than every
     * row the panel held at the send, under the question this turn asked: a
     * turn that finished with no answer stores none, and the last row is then
     * an older turn's.
     */
    const pendingFreshRef = useRef<{ taskId: string; afterId: number; question: string } | null>(null);
    const markPendingFresh = useCallback((rows: ChatMessage[]) => {
        const pending = pendingFreshRef.current;
        if (!pending) return;
        const status = useStore.getState().aiTasks.find(t => t.id === pending.taskId)?.status;
        // Still running: the follow-up effect attaches, and the attach marks it.
        if (status !== 'done') return;
        pendingFreshRef.current = null;
        const last = rows[rows.length - 1];
        const asked = rows[rows.length - 2];
        if (last?.role === 'assistant' && last.id > pending.afterId
            && asked?.role === 'user' && asked.content === pending.question) freshIdsRef.current.add(last.id);
    }, []);
    const loadHistory = useCallback(async (id: number | null = conversationIdRef.current) => {
        const seq = ++loadSeqRef.current;
        let rows: ChatMessage[] = [];
        if (id != null) {
            loadsInFlightRef.current++;
            try {
                rows = await api.getConversationMessages(id);
            } catch (e: any) {
                if (!/not found/i.test(String(e?.message))) throw e;
                forgetPreparedIn(id);
                if (conversationIdRef.current !== id) return null;
                setAsking(null);
                switchTo(null);
                id = null;
            } finally {
                loadsInFlightRef.current--;
            }
        }
        if (conversationIdRef.current !== id) return null;
        if (seq < shownLoadRef.current) return messagesRef.current;
        shownLoadRef.current = seq;
        if (id != null) unreadRef.current = false;
        const traces: Record<number, string> = {};
        for (const m of rows) {
            if (m.role === 'assistant' && m.reasoning) traces[m.id] = m.reasoning;
        }
        markPendingFresh(rows);
        // A refused turn's question stays beside its card ("kept above"): the
        // server dropped the unanswered turn, so no stored row brings it back,
        // and a reload (coming back to the app) would take it off the log. A
        // stored copy is one that ends the log: the same words asked earlier
        // and answered are another turn.
        const shown = turnErrorRef.current;
        const kept = shown?.keptIn === 'chat'
            ? messagesRef.current.find(m => m.id < 0 && m.role === 'user' && m.content === shown.text && splicedUserIdsRef.current.has(m.id))
            : undefined;
        const last = rows[rows.length - 1];
        if (kept && !(last?.role === 'user' && last.content === kept.content)) rows = [...rows, kept];
        // Ahead of the render, for an older load that answers before it.
        messagesRef.current = rows;
        setMessages(rows);
        // The turn in flight keeps its trace: it lives under a synthetic id no
        // stored row carries, and the panel's first-open load can land AFTER
        // an attach has replayed the reasoning into it.
        setReasoningByMsg(prev => {
            const live = streamingIdRef.current;
            return live != null && prev[live] ? { ...traces, [live]: prev[live] } : traces;
        });
        return rows;
    }, [switchTo, markPendingFresh]);

    // A reply arriving token by token is the clearest case of "not a moment to
    // reload": the text on screen is not in the database yet. `UpdatePrompt`
    // raises its banner instead and the update waits for the turn to finish.
    useEffect(() => (streaming ? holdReload('assistant-stream') : undefined), [streaming]);
    // So is a message typed and not sent, with the caret back in the lesson.
    const drafting = !!input.trim();
    useEffect(() => (drafting ? holdReload('assistant-draft') : undefined), [drafting]);

    // The first open lists the conversations and opens the newest — unless a
    // running turn has already taken the panel to its own (the follow-up
    // effect below), which is then the newest anyway.
    const historyLoadedRef = useRef(false);
    useEffect(() => {
        if (!open || historyLoadedRef.current) return;
        historyLoadedRef.current = true;
        if (!chosenRef.current) unreadRef.current = true;
        setLoadingHistory(true);
        api.getConversations()
            .then(rows => {
                setConversations(rows);
                if (!chosenRef.current) {
                    switchTo(rows[0]?.id ?? null);
                    unreadRef.current = conversationIdRef.current != null;
                }
                return loadHistory();
            })
            // An empty assistant is a fine degraded state — but let a NEXT open
            // retry, so a transient network failure isn't permanent.
            .catch(() => { historyLoadedRef.current = false; })
            .finally(() => setLoadingHistory(false));
    }, [open, loadHistory, switchTo]);

    // Which model is on the other end, refreshed while the panel is open. The
    // check is a real request to the model server, so it is polled slowly and
    // only when someone is looking at it — never on a timer behind a closed
    // panel. It also runs right after a turn finishes, which is the moment a
    // silent backend failure would otherwise look like "the assistant ignored me".
    // And the moment Settings saves a different model, provider, address or
    // key (`aiConfigRev`): the drawer is docked beside Settings, so a minute's
    // wait put the old model's name next to the field that had just changed it.
    const aiConfigRev = useStore(s => s.aiConfigRev);
    // The name moves on the same frame, from the store's mirror; the re-ask
    // below then confirms it and says whether the new model answers. Only
    // within one provider: across a switch the address and key change too, so
    // that label waits for the server.
    useEffect(() => {
        if (!aiConfigRev) return;
        const { aiProvider, aiModel } = useStore.getState();
        setStatus(s => {
            if (!s || !aiModel || s.provider !== aiProvider) return s;
            // The assistant follows the main model unless it has one of its own.
            const follows = !!s.chatModel && sameModel(s.chatModel, { provider: s.provider, model: s.model });
            return { ...s, model: aiModel, ...(follows ? { chatModel: { ...s.chatModel, model: aiModel } } : {}) };
        });
    }, [aiConfigRev]);
    // The server keeps a reachable answer for 30 s; right after a turn, which
    // may have failed because the provider just went away, the drawer asks for
    // a check of its own. A turn can end while the drawer is closed, so that
    // ask is owed until the next check runs; interval checks take the cache.
    const wasStreaming = useRef(false);
    const freshCheckOwed = useRef(false);
    useEffect(() => {
        const turnEnded = wasStreaming.current && !streaming;
        wasStreaming.current = streaming;
        if (turnEnded) freshCheckOwed.current = true;
        if (!open) return;
        let alive = true;
        const check = () => {
            setChecking(true);
            const asked = api.getAIStatus({ fresh: freshCheckOwed.current });
            freshCheckOwed.current = false;
            asked
                .then(s => { if (alive) { setStatus(s); setStatusStale(false); } })
                .catch(() => { if (alive) setStatusStale(true); })
                .finally(() => { if (alive) { setStatusLoading(false); setChecking(false); } });
        };
        check();
        const id = window.setInterval(check, 60_000);
        // Back from another tab or window, where a model may just have been
        // connected: Send must not stay greyed for the rest of the minute.
        const onVisible = () => { if (document.visibilityState === 'visible') check(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { alive = false; window.clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
    }, [open, streaming, aiConfigRev]);

    // As an overlay, the drawer takes selection away from the whole document so
    // that a drag out of the message list has nowhere to escape to — see the
    // `.assistant-overlay-open` rule in index.css for why marking only this
    // panel's own chrome unselectable was not enough. Docked, the page beside
    // the panel keeps its selection: it is a column of the app, not a modal.
    useEffect(() => {
        if (!open || docked) return;
        document.body.classList.add('assistant-overlay-open');
        return () => document.body.classList.remove('assistant-overlay-open');
    }, [open, docked]);

    // As an overlay it is a modal dialog with `Modal`'s contract: focus in and
    // back, Tab kept inside (it walked onto the page behind the backdrop),
    // Escape only while it is the topmost dialog — a report or a confirm it
    // opened closes first. Docked, the panel is a persistent part of the
    // workspace: no trap, and Escape belongs to whatever the learner is doing
    // in the page beside it.
    const overlayRef = useRef<HTMLDivElement>(null);
    useDialogFocus(open && !docked, overlayRef, { onEscape: () => onClose() });

    // A screen that opened the assistant with a question in hand (the project
    // dashboard's "ask about this project") fills the composer and sends nothing.
    // The learner reads it, edits it, decides. An auto-sent question would spend
    // their model on something they didn't ask for, and the reply would be
    // sitting there before they'd read the prompt. Their own words under a
    // button that says "Ask" (search) are the exception: `asking`, below.
    //
    // It can arrive while the panel is already open (search, over a docked
    // panel), and over a message half written: that message stays, with the
    // question under it. Only a question filled in before, and neither
    // touched nor sent since, is replaced.
    // `text` is the box as the last fill left it, `under` what was there
    // before it and `untyped` that part's untyped spans.
    const prefilledRef = useRef<{ text: string; under: string; untyped: string[] } | null>(null);
    /** A handed-over question on its way out of the box: the box's text, until it is sent or has to wait there. */
    const [asking, setAsking] = useState<string | null>(null);
    useEffect(() => {
        if (!open || assistantPrefill === null) return;
        const handed = consumeAssistantPrefill();
        if (!handed?.text) return;
        const pending = handed.text;
        const last = prefilledRef.current;
        const { under, untyped } = last && last.text === inputNow.current
            ? last
            : { under: inputNow.current, untyped: untypedRef.current };
        const text = under.trim() ? `${under}\n\n${pending}` : pending;
        setInput(text);
        prefilledRef.current = { text, under, untyped };
        // The screen wrote it, not the learner: never offered back as theirs.
        untypedRef.current = [...untyped, pending];
        // Only alone: a message half written is not sent for them.
        setAsking(handed.send && !under.trim() ? text : null);
        // The question and its answer are in the conversation, not in the list.
        if (handed.send) setShowList(false);
        if (typingIsCheap()) requestAnimationFrame(() => inputRef.current?.focus());
    }, [open, assistantPrefill, consumeAssistantPrefill, inputRef]);

    // About you reaches the assistant whenever it has anything in it; the line
    // under the composer says so, and Edit opens it.
    const aboutYouFilled = useAboutYou(s => s.filled);
    useEffect(() => { if (open) refreshAboutYou(); }, [open]);
    const openAboutYou = useCallback(() => {
        navigate('/settings#learning/learner-profile');
        if (!docked) onClose();
    }, [navigate, docked, onClose]);

    useEffect(() => {
        if (!open) return;
        // Focus the composer on a mouse+keyboard machine only. On a phone,
        // focusing raises the on-screen keyboard, which shoves the whole
        // conversation up the moment the drawer opens — and reopening the
        // assistant to RE-READ an answer is at least as common as asking a new
        // question. There the learner taps the box when they mean to type.
        if (!typingIsCheap()) return;
        // While a talk goes on its bar has the message box's place.
        const id = requestAnimationFrame(() => (useTalk.getState().phase === 'idle' ? inputRef.current : talkBarRef.current)?.focus());
        return () => cancelAnimationFrame(id);
    }, [open, inputRef]);

    // Resolve every `[[open:…]]` id the conversation contains — including the
    // ones in messages loaded from HISTORY, not just a reply streamed in this
    // session. Without this the buttons existed only on the device that asked
    // the question: the same conversation opened on the phone rendered the
    // stripped text with nothing to tap.
    useEffect(() => {
        if (!open) return;
        const pending: number[] = [];
        for (const m of messages) {
            if (m.role !== 'assistant') continue;
            // Every id a control on this message will carry: topics it points
            // at, checks it offers, cards it proposes. One resolver, one rule —
            // an id that comes back with no row draws nothing.
            const writes = splitWriteBlocks(m.content);
            const ids = [
                ...splitOpenTargets(m.content).targets.map(t => t.nodeId),
                ...splitChecks(m.content).checks.map(c => c.nodeId),
                ...writes.cards.map(c => c.nodeId),
                ...writes.topics.map(c => c.nodeId),
                ...writes.links.map(c => c.nodeId),
                ...writes.saves.flatMap(s => (s.to.kind === 'topic' ? [s.to.nodeId] : [])),
                // A card's `topic: 4:17` may still be arriving as `4:1`.
                ...(m.id === streamingId ? [] : compareTopicIds(m.content)),
            ];
            for (const id of ids) {
                if (askedRef.current.has(id)) continue;
                askedRef.current.add(id);
                pending.push(id);
            }
        }
        // The server reads 20 ids a request (`nodeLabels`, server/today.js).
        for (let at = 0; at < pending.length; at += 20) {
            const batch = pending.slice(at, at + 20);
            api.resolveNodeLabels(batch)
                .then(rows => setLabels(prev => {
                    const next = { ...prev };
                    for (const r of rows) next[r.id] = r;
                    return next;
                }))
                // No button beats a button that lies — but a network blip shouldn't
                // retire these ids for good, so let the next message try again.
                .catch(() => { for (const id of batch) askedRef.current.delete(id); });
        }
    }, [open, messages, streamingId]);

    // Opening lands on the newest message. `loadingHistory` is in the deps
    // because the first open paints an empty box and *then* fills it — sticking
    // only on `open` would scroll a list that has no rows yet. The conversation
    // list shares the scroll box and opens at its top, newest first; leaving it
    // lands on the newest message again. A question sent while the history was
    // still loading outdates that load, so its end does not take the question
    // off the top for the bottom.
    /** The question the view was last put under, at the top of the log. */
    const placedRef = useRef<PlacedQuestion | null>(null);
    /** What `placedRef` held when the running history load began. */
    const loadRef = useRef<{ placed: PlacedQuestion | null } | null>(null);
    useEffect(() => {
        if (!open) { loadRef.current = null; return; }
        const load = loadRef.current;
        loadRef.current = loadingHistory ? { placed: placedRef.current } : null;
        if (showList) scroll.toTop();
        else if (!loadingHistory && load && placedRef.current && placedRef.current !== load.placed) return;
        else scroll.toBottom();
    }, [open, loadingHistory, showList, scroll]);

    // A search result opens at the message that matched, once it is drawn:
    // after the landing above, so this wins; nothing a turn does moves the
    // view afterwards (`useReadingScroll`). The hook's `toRow` puts it a third of
    // the way down, so the turn before it (usually the question it answers)
    // shows above it. Rows carry their saved id (`data-message-id`), so a
    // message sent this session is found under the id the search returns.
    // Once the conversation is drawn the jump is spent, found or not: a
    // pending jump must never fire later and pull the reader away from where
    // they are.
    useEffect(() => {
        const id = jumpToRef.current;
        const content = scroll.contentRef.current;
        if (id == null || !open || showList || loadingHistory || !content) return;
        jumpToRef.current = null;
        const el = content.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
        if (!el) return;
        // Its first searched word must show, however long the message: in
        // the message itself, never its date above it. The marked word is the
        // only mark: the message around it is not framed.
        const hit = firstShown(foundRanges(el.querySelector('[data-read-turn]') ?? el, foundWords ?? []));
        scroll.toRow(el, hit);
    }, [open, showList, loadingHistory, messages, scroll, foundWords]);
    // The searched words are marked wherever they stand in the open
    // conversation, like a find in the page, and stay while the reader reads. Redrawn
    // with the messages (a re-render replaces text nodes the marks were on)
    // and with `docked`, which draws the whole panel anew. Only the messages
    // themselves are read: a date above one is not its words.
    useEffect(() => {
        const content = scroll.contentRef.current;
        if (!foundWords?.length || !open || showList || loadingHistory || !content || !canMarkFoundWords()) return;
        // The boxes are placed in pixels and live outside React's own nodes,
        // so they are drawn again, once a frame at most, when the panel
        // changes width (a resize, a picture loading), when the fonts arrive,
        // and when anything under the messages changes that is not a box
        // layer (a part of an answer redrawn on its own can drop a layer).
        let clear = () => {};
        const draw = () => {
            clear();
            const ranges: Range[] = [];
            for (const el of content.querySelectorAll('[data-message-id] [data-read-turn]')) {
                ranges.push(...foundRanges(el, foundWords, FOUND_MAX - ranges.length));
                if (ranges.length >= FOUND_MAX) break;
            }
            clear = drawFoundBoxes(content, ranges);
        };
        let frame = 0;
        const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
        draw();
        const changed = new MutationObserver(records => { if (!onlyFoundMarks(records)) later(); });
        changed.observe(content, { childList: true, subtree: true, characterData: true });
        let sized = false;
        const resized = new ResizeObserver(() => { if (sized) later(); sized = true; });
        resized.observe(content);
        let live = true;
        if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(() => { if (live) later(); });
        return () => { live = false; changed.disconnect(); resized.disconnect(); cancelAnimationFrame(frame); clear(); };
    }, [foundWords, open, showList, loadingHistory, messages, scroll, docked]);

    // A question sent from this panel goes to the top of the view, and its
    // answer is written below it; it carries a provisional (negative) id. The
    // question of a failed turn put back beside its error card carries one too
    // (`splicedUserIdsRef`): it keeps the top only when it is the question
    // sent here (the server dropped it), never for a turn from another device.
    // A stored row never moves the view: a conversation being opened lands on
    // its newest message (above), and the stored copy of a question already
    // placed replaces it in place (below). Nothing else a turn does moves the
    // log: the reader reads down at their own pace.
    const lastRow = messages[messages.length - 1];
    const lastQuestionId = lastRow?.role === 'user' ? lastRow.id : null;
    const lastQuestionText = lastRow?.role === 'user' ? lastRow.content : null;
    const storedBefore = newestStoredQuestion(messages);
    /** The words of the last question sent here, until its stored copy arrives. */
    const sentRef = useRef<string | null>(null);
    useEffect(() => {
        if (lastQuestionId == null || lastQuestionId === placedRef.current?.id) return;
        const content = lastQuestionText ?? '';
        const putBack = splicedUserIdsRef.current.has(lastQuestionId);
        if (!anchorsView(lastQuestionId, putBack, content, sentRef.current)) return;
        sentRef.current = putBack ? null : content;
        placedRef.current = { id: lastQuestionId, content, after: storedBefore };
        scroll.anchor(lastQuestionId);
        // The conversation moves on: the searched words were for finding a place in it.
        setFoundWords(null);
    }, [lastQuestionId, lastQuestionText, storedBefore, scroll]);

    // The question the view was put under, followed when its row changes: its
    // provisional copy swapped for the stored one keeps the place (the room
    // under it is measured from the new row); a question that left the list
    // (a failed turn takes its question off) takes the room with it, or a
    // screen of blank space would stay under the previous answer.
    useEffect(() => {
        const placed = placedRef.current;
        if (!placed || messages.some(m => m.id === placed.id)) return;
        const stored = storedCopyOf(placed, messages);
        if (stored) {
            sentRef.current = null;
            placedRef.current = { ...placed, id: stored };
            scroll.retarget(stored);
        } else {
            // The words stay ours: a refused turn puts this question back,
            // and it keeps the top (anchorsView compares them).
            placedRef.current = null;
            scroll.release();
        }
    }, [messages, scroll]);

    // Whether the reply now runs past the bottom edge: after every render,
    // because a streamed frame, a picture or a lookup row can each make it.
    // A no-op unless the answer changed (`measure` holds the last one).
    useEffect(() => { scroll.measure(); });

    useEffect(() => { messagesRef.current = messages; }, [messages]);

    /**
     * Write a repaired (or rebuilt) visual back into the stored reply.
     *
     * Without this an auto-repairing block re-runs the model on EVERY page load
     * — and, worse, a fix the learner watched happen is gone the next time they
     * open the drawer.
     */
    // The saved row's id for a message, a fresh answer's synthetic one mapped
    // through: what a visual names as its origin, so the server can count the
    // builds one answer starts by itself (server/visualBuilds.js).
    const savedMessageId = (id: number): number | undefined => {
        const dbId = dbIdRef.current.get(id) ?? id;
        return dbId > 0 ? dbId : undefined;
    };
    const persistRepair = (messageId: number, originalCode: string, repairedCode: string) => {
        const msg = messagesRef.current.find(m => m.id === messageId);
        if (!msg || !msg.content.includes(originalCode)) return;
        const newContent = msg.content.split(originalCode).join(repairedCode);
        setMessages(prev => prev.map(m => (m.id === messageId ? { ...m, content: newContent } : m)));
        const dbId = dbIdRef.current.get(messageId) ?? messageId;
        // A history message already carries its real id; a synthetic one that
        // never got mapped (a turn the server did not save) has nothing to
        // write to, and the in-session render is fixed either way.
        if (dbId > 0) api.updateChatMessage(dbId, newContent).catch(() => { });
    };
    // One handler per message, the same function on every render: `Markdown`
    // is memoised, and a new arrow each render made every earlier answer
    // re-parse its markdown on every token of the one arriving. It reads only
    // refs, so the first one made for a message stays right.
    const repairHandlers = useRef(new Map<number, (originalCode: string, repairedCode: string) => void>());
    const repairHandlerFor = (messageId: number) => {
        let handler = repairHandlers.current.get(messageId);
        if (!handler) {
            handler = (originalCode, repairedCode) => persistRepair(messageId, originalCode, repairedCode);
            repairHandlers.current.set(messageId, handler);
        }
        return handler;
    };

    /** Add a reasoning delta to a turn, opening its panel while it is thinking. */
    const appendReasoning = useCallback((id: number, delta: string) => {
        if (!delta) return;
        reasoningPaint.push(id, delta);
        // Opens while the model thinks BEFORE answering. A later pass of
        // thinking (after a lookup, with the answer already on screen) leaves
        // it as it is: re-opening there pushed the answer the learner was
        // reading down the panel, and nothing ever folded it shut again.
        if (!userToggledReasoningRef.current.has(id) && !contentStartedRef.current) {
            setReasoningOpen(prev => (prev[id] ? prev : { ...prev, [id]: true }));
        }
    }, [reasoningPaint]);

    /** First answer token: there is something to read now, so fold the trace away. */
    const noteContentStarted = useCallback((id: number) => {
        if (contentStartedRef.current) return;
        contentStartedRef.current = true;
        if (!userToggledReasoningRef.current.has(id)) {
            setReasoningOpen(prev => ({ ...prev, [id]: false }));
        }
    }, []);

    /** The learner's choice, which from here on beats the automatic behaviour. */
    const toggleReasoning = useCallback((id: number) => {
        userToggledReasoningRef.current.add(id);
        setReasoningOpen(prev => ({ ...prev, [id]: !prev[id] }));
    }, []);

    /**
     * Follow a turn that is ALREADY running.
     *
     * The generation is a background task, so the device that asked the
     * question is not necessarily the device watching the answer: without this,
     * a turn started on the desktop would be, on the phone, a question with
     * nothing under it and no sign anything was happening. The question is
     * already persisted, so there is nothing to splice in from task metadata.
     *
     * Aborting here only detaches this panel. The task keeps running and the
     * server persists the turn either way, which is what makes reattaching safe
     * to do from two devices at once.
     */
    const attachToTask = useCallback(async (taskId: string) => {
        const assistantId = -Date.now() - 1;
        const controller = new AbortController();
        abortRef.current = controller;
        liveTaskRef.current = taskId;
        // Followed from here on: this attach marks the answer itself.
        if (pendingFreshRef.current?.taskId === taskId) pendingFreshRef.current = null;
        setStreamingId(assistantId);
        contentStartedRef.current = false;
        setStreamed('');
        trackActions([]);
        setStreaming(true);
        setStoppedPartial(false);
        let full = '';
        let stopped = false;
        // The terminal error frame, kept for the finally block: a followed turn
        // that failed has to say so in THIS panel, not only in the dock.
        let failed: string | null = null;
        let failedNoModel = false;
        let failedRecord: FailureFacts | null = null;
        let terminal = false;
        // The terminal frame's STORED answer and the rows measured in it — a
        // pair: the streamed text and the stored one differ by the resolved
        // citation markers, and a row's position belongs to one of them.
        let settledContent: string | null = null;
        let settledActions: AiAction[] | null = null;
        let settledPhotos: ChatPhoto[] | null = null;
        let settledCitations: Citation[] | null = null;
        // The row the server stored the answer under (the terminal frame
        // carries what the turn returned, its id among it).
        let savedId: number | null = null;
        // Who wrote it, and what the settings it changes held before.
        let wroteIt: Pick<ChatMessage, 'answered_by' | 'settings_before'> = {};
        try {
            for await (const evt of api.attachTask(taskId, controller.signal)) {
                if (evt.done || evt.cancelled) {
                    terminal = true;
                    stopped = !!evt.cancelled;
                    if (typeof evt.content === 'string' && evt.content.trim()) {
                        settledContent = evt.content;
                        settledPhotos = Array.isArray(evt.photos) ? evt.photos as ChatPhoto[] : null;
                        settledCitations = Array.isArray(evt.citations) ? evt.citations as Citation[] : null;
                    }
                    // Stopped, and none of its text kept: the model had declined.
                    else if (stopped) full = '';
                    settledActions = Array.isArray(evt.actions) ? evt.actions as AiAction[] : null;
                    if (typeof evt.assistantMessageId === 'number') savedId = evt.assistantMessageId;
                    wroteIt = { answered_by: evt.answeredBy ?? null, settings_before: evt.settingsBefore ?? null };
                    break;
                }
                if (typeof evt.thinkingChunk === 'string') appendReasoning(assistantId, evt.thinkingChunk);
                // The lookups, as the device that asked sees them — the server
                // replays the latest list on attach and every change after.
                if (Array.isArray(evt.actions)) trackActions(evt.actions as AiAction[]);
                if (typeof evt.chunk === 'string' && evt.chunk) {
                    noteContentStarted(assistantId);
                    full += evt.chunk;
                    setStreamed(full);
                }
                if (evt.error) {
                    failed = serverText(evt) || evt.error;
                    failedNoModel = evt.failure?.noModel === true;
                    failedRecord = evt.failure ?? null;
                    throw new Error(evt.error);
                }
            }
        } catch {
            // A bare throw here — the socket dying mid-stream, say — is not a
            // failed task. Only the error frame above counts as a failure.
        } finally {
            // The last of the trace, before the turn becomes a message.
            reasoningPaint.flush();
            if (abortRef.current === controller) abortRef.current = null;
            if (liveTaskRef.current === taskId) liveTaskRef.current = null;
            if (stopped && full.trim()) setStoppedPartial(true);
            // A dropped socket releases the id so the effect below re-follows a
            // still-running task, after a growing pause and at most
            // MAX_REATTACH times: an unreachable server otherwise loops.
            if (!terminal && !failed && !controller.signal.aborted) {
                const tries = (reattachTriesRef.current.get(taskId) ?? 0) + 1;
                reattachTriesRef.current.set(taskId, tries);
                if (tries <= MAX_REATTACH) {
                    window.setTimeout(() => releaseTask(taskId), REATTACH_DELAY_MS * tries);
                }
            }
            // A FINISHED answer goes into the list under the same id before the
            // history comes back to replace it, so it does not blink out. A
            // partial one never does: it would read as the whole answer. A turn
            // that changed a setting and said nothing is an answer too.
            const looked = actionsRef.current;
            const changed = changesOf(settledActions ?? looked).length > 0;
            if (terminal && (full.trim() || changed)) {
                // The stored pair when the server sent it; the streamed pair
                // otherwise. Never one of each.
                const shown = settledContent ?? full;
                const rows = settledContent != null || (settledActions && !full.trim()) ? settledActions : (looked.length ? looked : null);
                // Followed live, so fresh as a turn this panel sent: a
                // `[[set:…]]` change is applied once, with Undo. Under both ids,
                // as `send` does, so the history reload below keeps the turn
                // (and its apply-once key) rather than reading it as old.
                freshIdsRef.current.add(assistantId);
                if (savedId != null) {
                    dbIdRef.current.set(assistantId, savedId);
                    freshIdsRef.current.add(savedId);
                }
                setMessages(prev => [...prev, {
                    id: assistantId, role: 'assistant', content: shown,
                    actions: rows,
                    ...wroteIt,
                    ...(settledContent != null && settledPhotos?.length ? { photos: settledPhotos } : {}),
                    ...(settledContent != null && settledCitations?.length ? { citations: settledCitations } : {}),
                    created_at: new Date().toISOString(),
                } as ChatMessage]);
                say(shown);
            }
            setStreaming(false);
            setStreamed('');
            setStreamingId(null);
            // The settled row carries its own stored list (`chat_messages.actions`).
            trackActions([]);
            // Settle from the database however it ended: canonical row ids and
            // the persisted trace, which also retires the provisional id above.
            // On a FAILURE this is what takes the question back off the screen —
            // the server drops an unanswered turn, and a watching device that
            // skipped the reload would go on showing a question the
            // conversation no longer contains. Stop (aborted, panel still open)
            // settles too; a close or unmount does not.
            if (!controller.signal.aborted || openRef.current) {
                const rows = await loadHistory().catch(() => null);
                if (failed && rows) {
                    // Put the question back and raise the same inline card a
                    // direct send that failed raises — the dock chip alone told
                    // a learner reading this panel nothing about the turn they
                    // were watching. The task's meta carries the text the turn
                    // was sent with; when the LAST user row already says it, the
                    // turn was partially answered and its row survived, so
                    // nothing is spliced and the card sits under it.
                    const taskMeta = useStore.getState().aiTasks.find(t => t.id === taskId)?.meta;
                    const question = taskMeta?.message ?? '';
                    const lastUser = [...rows].reverse().find(m => m.role === 'user');
                    if (question && (!lastUser || lastUser.content !== question)) {
                        const bubbleId = -Date.now() - 2;
                        splicedUserIdsRef.current.set(bubbleId, question);
                        setMessages(prev => [...prev, {
                            id: bubbleId, role: 'user', content: question, asked_with: chatModelRef.current,
                            created_at: new Date().toISOString(),
                        } as ChatMessage]);
                    }
                    setTurnError({ message: failed, failure: failedRecord, text: question, keptIn: 'chat', picked: !!taskMeta?.picked, noModel: failedNoModel });
                }
            }
        }
    }, [appendReasoning, noteContentStarted, loadHistory, trackActions, say, reasoningPaint, releaseTask]);

    // Pick up a global turn that is already in flight.
    //
    // The task list is the one the TaskDock draws, kept live by its own SSE
    // feed — which is the point: the dock would otherwise say the turn is
    // thinking while the panel that turn BELONGS to shows a question with
    // nothing under it. Reading the same list means no polling and no delay,
    // on the phone as much as on the desktop.
    //
    // Skipped while this panel is the one generating, and each task is followed
    // at most once — a task stays in the list for a while after it finishes.
    //
    // NO per-run cleanup: the turn moves on (queued, running) while the history
    // request is out, so a cleanup would cancel the attach before it returned. The continuation checks
    // the refs instead: a panel closed meanwhile releases the id so reopening
    // follows, and a panel whose own Send started meanwhile (`abortRef` is set
    // synchronously there) does not attach on top of it.
    //
    // A turn belongs to a conversation, and following it means showing that
    // one: the panel switches to it (the switcher is locked while a turn
    // streams, so this is only ever a turn started elsewhere or before a
    // reload, and it is in the newest conversation anyway).
    //
    // A talk holds the panel on its own conversation: a turn started elsewhere
    // is followed once the talk is over.
    const talkRuns = useTalk(s => s.phase !== 'idle');
    useEffect(() => {
        if (!open || streaming || talkRuns) return;
        const active = useStore.getState().aiTasks.find(t => t.kind === 'today_chat'
            && (t.status === 'running' || t.status === 'queued'));
        if (!active || attachedRef.current.has(active.id)) return;
        const target = typeof active.meta?.conversationId === 'number' ? active.meta.conversationId : conversationIdRef.current;
        if (leftRef.current.has(active.id) && target !== conversationIdRef.current) return;
        attachedRef.current.add(active.id);
        if (target !== conversationIdRef.current) {
            switchTo(target);
            unreadRef.current = target != null;
            setShowList(false);
            setTurnError(null);
            setFoundWords(null);
        }
        // Reload first: the server persists the question before it calls the
        // model, so on a device that has never seen this turn it is not in the
        // list yet — and an answer arriving above no question reads as a reply
        // to whatever came before it.
        loadHistory(target)
            .catch(() => null)
            .then(() => {
                // A talk began while it was read: followed once that is over.
                if (useTalk.getState().phase !== 'idle') attachedRef.current.delete(active.id);
                else if (openRef.current && !abortRef.current && conversationIdRef.current === target) attachToTask(active.id);
                else {
                    attachedRef.current.delete(active.id);
                    if (conversationIdRef.current !== target) leftRef.current.add(active.id);
                }
            });
        // The conversation is in the list for a turn left above: coming back
        // to it is what follows it then.
    }, [open, streaming, talkRuns, chatTasks, released, conversationId, loadHistory, attachToTask, switchTo]);

    // And a global turn that already FAILED while nobody was watching. The
    // question comes off the screen with the failure (the server drops an
    // unanswered turn), so without this the panel simply shows the previous
    // conversation and the only trace of the turn is the dock's chip. Surface
    // it exactly as a watched failure is: question restored, inline card,
    // retry hands the text back.
    // The dock keeps finished tasks briefly; that is the window this reads, so
    // a panel opened later shows nothing, which is right — the turn is over.
    // A record of a turn the app stopped under is kept until dismissed; it is
    // raised only while its question is still the last, unanswered message.
    useEffect(() => {
        if (!open || streaming) return;
        // Only this conversation's: a card about a question asked in another
        // one would sit under an exchange it has nothing to do with.
        const { aiTasks } = useStore.getState();
        const failures = aiTasks.filter(t => t.kind === 'today_chat'
            && t.status === 'error' && !attachedRef.current.has(t.id)
            && t.meta?.conversationId === conversationIdRef.current);
        if (!failures.length) return;
        // Several can be listed at once (each lives ~3 min after it settles);
        // the LATEST failure is the one still true — an earlier one may have
        // been retried since, and its card would read as news that no longer
        // holds.
        const failed = failures.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));
        attachedRef.current.add(failed.id);
        // A LATER turn asking the same question that COMPLETED is the retry of
        // this failure: the transcript already carries the question and its
        // answer, so raising the card would fault a turn that went through
        // (one clean exchange sitting under a red card saying it never arrived).
        const latestQuestion = failed.meta?.message ?? '';
        const superseded = !!latestQuestion && aiTasks.some(t =>
            t.id !== failed.id
            && t.kind === 'today_chat'
            && t.createdAt > failed.createdAt
            && t.meta?.message === latestQuestion
            && t.status === 'done');
        if (superseded) return;
        // Guarded by refs, not a per-run cleanup (see above): closed, or a new
        // Send under way, and the card is not raised.
        loadHistory()
            .catch(() => { })
            .then(rows => {
                if (!openRef.current || abortRef.current || !rows) return;
                let question = failed.meta?.message ?? '';
                // The last user row already saying it means the turn was
                // partially answered and its row survived — splice nothing,
                // the card sits under the existing question.
                const lastUser = [...rows].reverse().find(m => m.role === 'user');
                // A record of a turn the app stopped under stays until it is
                // dismissed (days, not minutes), so it outlives its retry: the
                // card is raised only while the conversation still ends on
                // that question with no answer after it. A question too long
                // for the record (server/taskStore.js) is that last row when
                // its first characters, length and hash are the ones the
                // record kept: a retry keeps the original row, however old, and a
                // different question asked since is never taken for it.
                if (failed.failure?.interrupted) {
                    const last = rows[rows.length - 1];
                    if (!last || last.role !== 'user') return;
                    if (failed.meta?.message == null) {
                        const head = failed.meta?.messageHead;
                        const length = failed.meta?.messageLength;
                        const hash = failed.meta?.messageHash;
                        if (typeof head !== 'string' || typeof hash !== 'string' || last.content.length !== length
                            || !last.content.startsWith(head) || questionHash(last.content) !== hash) return;
                        question = last.content;
                    } else if (last.content !== question) return;
                }
                if (question && (!lastUser || lastUser.content !== question)) {
                    const bubbleId = -Date.now() - 2;
                    splicedUserIdsRef.current.set(bubbleId, question);
                    setMessages(prev => [...prev, {
                        id: bubbleId, role: 'user', content: question,
                        created_at: new Date().toISOString(),
                    } as ChatMessage]);
                }
                setTurnError({ message: storedError(failed) || tr("The answer could not be written."), failure: failed.failure ?? null, text: question, keptIn: 'chat', picked: !!failed.meta?.picked, stopped: failed.failure?.interrupted === true, noModel: failed.failure?.noModel === true });
            });
    }, [open, streaming, chatTasks, released, loadHistory, conversationId, tr]);

    // A stopped turn's card holds only while the log still ends on its question:
    // history read since that shows an answer after it (the question asked again
    // on another device) retires the card.
    useEffect(() => {
        if (!turnError?.stopped || streaming) return;
        const last = messages[messages.length - 1];
        if (!last || last.role !== 'user' || last.content !== turnError.text) setTurnError(null);
    }, [messages, turnError, streaming]);

    // `keepComposer`: a tapped answer under the assistant's question. It is the
    // whole message, so a draft typed meanwhile and files waiting to go stay in
    // the composer for the next send, and an upload still running holds nothing.
    // `resend`: a refused question's own attachments, sent again by Try again in
    // place of the composer's, which belong to the next draft. Given at all
    // (even empty), the send is that retry and leaves the composer alone.
    // `untyped`: for a retry, what in its text the learner did not type; a
    // send from the composer takes the composer's own.
    const send = useCallback(async (text: string, { keepComposer = false, resend, untyped: retryUntyped }: { keepComposer?: boolean; resend?: ComposerFile[]; untyped?: string[] } = {}) => {
        const message = text.trim();
        // A message may be files alone; it waits for an upload still running.
        const files = composerRef.current;
        const fromComposer = !keepComposer && resend === undefined;
        if (streaming || (fromComposer && (files.busy || files.failed.length > 0)) || (!message && (keepComposer || (resend ? !resend.length : !files.ready.length)))) return;
        const wasUnread = unreadRef.current;
        unreadRef.current = false;
        pickRef.current++;
        // Words of a talk that are saved and not read back yet (that read
        // failed, or is on its way) stay above the question: their own log
        // goes with the talk's line, and the next history replaces them.
        const talk = useTalk.getState();
        if (talk.over && talk.conversationId === conversationIdRef.current) {
            const held = new Set(messagesRef.current.map(m => m.id));
            const said = talk.turns.flatMap(({ id, role, text: content }): ChatMessage[] => (id === null || held.has(id) || !content.trim() ? [] : [{ id, role, content, created_at: new Date().toISOString() }]));
            if (said.length) {
                messagesRef.current = [...messagesRef.current, ...said];
                setMessages(messagesRef.current);
            }
        }
        clearTalkNotice();

        // A spliced bubble saying exactly what is being sent now IS that send's
        // text — retire it so the real send replaces it instead of stacking a
        // second identical question (the retry button hit this: "Hello",
        // "Hello", answer). Resolved from the ref, not inside the updater, so a
        // StrictMode double-invocation cannot undo the removal.
        const retiring = [...splicedUserIdsRef.current]
            .filter(([, spliced]) => spliced === message).map(([id]) => id);
        if (retiring.length) {
            retiring.forEach(id => splicedUserIdsRef.current.delete(id));
            setMessages(prev => prev.filter(m => !retiring.includes(m.id)));
        }

        const userId = -Date.now();
        const assistantId = userId - 1;
        // The chips leave the composer and ride on the question; a turn that
        // produces nothing puts them back (the server hands them back too).
        const sentFiles: ComposerFile[] = keepComposer ? [] : resend ?? files.take();
        const sentAttachments = sentFiles.map(f => f.server).filter((a): a is ChatAttachment => !!a);
        // A retry whose spans are not known (a question read back from the
        // log) counts as not typed at all: never offered back as theirs.
        const sentUntyped = untypedOfSend({
            message, picked: keepComposer, given: retryUntyped, retry: !fromComposer, composer: fromComposer ? untypedRef.current : [],
        });
        if (fromComposer) { untypedRef.current = []; prefilledRef.current = null; }
        // The same words, with no new files, under a STORED question that has
        // no answer (a turn the app stopped under): the server answers that
        // row rather than writing another (runChatTurn), so the screen shows
        // the one it has, and a failure leaves it there.
        const shown = messagesRef.current;
        const lastShown = shown[shown.length - 1];
        const asksAgain = !!message && sentAttachments.length === 0
            && lastShown?.role === 'user' && lastShown.id > 0 && lastShown.content === message;
        // A resent question was not in the composer: a draft typed since stays.
        if (fromComposer) setInput('');
        // The conversation moves on: the searched words were for finding a
        // place in it. Said here too because a question asked again adds no
        // row, so the effect that clears them on a new question never runs.
        setFoundWords(null);
        jumpToRef.current = null;
        setStreamed('');
        setStreamingId(assistantId);
        contentStartedRef.current = false;
        setStreaming(true);
        setTurnError(null);
        setStoppedPartial(false);
        // A new chat learns its id from the turn; if the turn fails, the
        // server drops that conversation, so the panel goes back to none.
        const startedNew = conversationIdRef.current == null;
        // The newest stored row before this turn: its answer, if read back
        // from history after a dropped socket, is a row above it.
        const knownBefore = messagesRef.current.reduce((top, m) => Math.max(top, m.id), 0);
        pendingFreshRef.current = null;
        // A load still in flight (a change heard on the feed, a return to the
        // page) read the conversation before this question, and applied now
        // it would take the question off the screen. It is outdated instead,
        // and the conversation is read again once the turn settles.
        const outdated = loadsInFlightRef.current > 0;
        shownLoadRef.current = ++loadSeqRef.current;
        // The model it goes to, for the mark above it if that is a new one.
        const askedWith = chatModelRef.current;
        if (asksAgain) setMessages(prev => prev.map(m => (m.id === lastShown.id ? { ...m, asked_with: askedWith } : m)));
        else setMessages(prev => [...prev, {
            id: userId, role: 'user', content: message, asked_with: askedWith, created_at: new Date().toISOString(),
            ...(sentAttachments.length ? { attachments: sentAttachments.map(a => ({ ...a, sent: true })) } : {}),
        } as ChatMessage]);

        const sentSeq = shownLoadRef.current;
        const controller = new AbortController();
        abortRef.current = controller;
        let full = '';
        let failed = '';
        let failedNoModel = false;
        let failedRecord: FailureFacts | null = null;
        // The computer gave no answer: the card says so in the connection
        // line's own calm tone, not as an error of the assistant's.
        let failedUnreached = false;
        // Attached files the server no longer had (a 409 names them).
        let missing: number[] = [];
        // The row the server persisted for this turn. The optimistic message
        // below carries a synthetic negative id, so without this a visual
        // repaired in THIS turn has no row to be written back to, and the
        // repair would be lost on reload.
        let savedId: number | null = null;
        // The background task this turn runs as, once the server has accepted
        // it. From that frame on the turn EXISTS whatever happens to this
        // socket, and a broken socket is re-followed rather than reported.
        let taskId: string | null = null;
        let terminal = false;
        // Ended by Stop: the server cancelled the task and kept what it had.
        let stopped = false;
        // The stored answer, handed back in the terminal frame: the same text
        // with its `[[src:N]]` grounding markers resolved into the documents
        // they cited. Preferred over the streamed text so this message and the
        // same one re-read from history are identical.
        let settled: string | null = null;
        // …and the lookup rows measured in THAT text. A pair with `settled`:
        // the rows streamed live are measured in the streamed text, and cutting
        // the stored one at their positions lands a few characters off.
        let settledActions: AiAction[] | null = null;
        // Who wrote it, and what the settings it changes held before.
        let wroteIt: Pick<ChatMessage, 'answered_by' | 'settings_before'> = {};
        // …and the photos THAT text places (server/chatPhotos.js).
        let settledPhotos: ChatPhoto[] | null = null;
        let settledCitations: Citation[] | null = null;
        // Reasoning arrived: the server keeps a failed turn that got this far
        // (its question and the trace), so its failure is read from history.
        let reasoned = false;
        setShowList(false);
        try {
            const stream = api.streamAssistant(message, {
                conversationId: conversationIdRef.current,
                // WHERE the learner is, as ids; the server reads what is there.
                context: learnerPage(),
                attachments: sentAttachments.map(a => a.id),
                // A pressed answer: if the turn fails as a background task, its
                // retry must leave the composer alone too.
                picked: keepComposer,
                untyped: sentUntyped,
            }, {
                signal: controller.signal,
                onDone: meta => { savedId = meta.assistantMessageId; settled = meta.content ?? null; settledActions = meta.actions ?? null; wroteIt = { answered_by: meta.answeredBy ?? null, settings_before: meta.settingsBefore ?? null }; settledPhotos = meta.photos ?? null; settledCitations = meta.citations ?? null; terminal = true; stopped = !!meta.cancelled; if (stopped && !settled?.trim()) full = ''; },
                onThinkingChunk: delta => { if (delta.trim()) reasoned = true; appendReasoning(assistantId, delta); },
                onTask: id => { taskId = id; liveTaskRef.current = id; attachedRef.current.add(id); },
                onNote: setNote,
                onActions: trackActions,
                // A new chat learns its id from the turn's first frame.
                onConversation: id => { if (conversationIdRef.current !== id) switchTo(id); },
            });
            for await (const chunk of stream) {
                noteContentStarted(assistantId);
                setNote('');
                full += chunk;
                setStreamed(full);
            }
        } catch (e: any) {
            // The server's error frame on a turn that produced nothing (no
            // model, a refused key): the server dropped the turn, so it is
            // settled here and the card below says why. A turn that wrote or
            // reasoned first is kept by the server; it stays on the follow-up
            // path, which reads it back and raises the card under it.
            // One that changed a setting is kept too (server/chatTurn.js `saveAssistant`).
            // One the model declined keeps its question there, whatever it wrote;
            // files sent without words stay on the card, to be sent again.
            const refused = e?.failure?.finishReason === 'content_filter';
            if (refused && !message) { full = ''; reasoned = false; }
            if (e?.turnEnded && !full.trim() && !reasoned && !changesOf(actionsRef.current).length) terminal = true;
            if (refused && message) terminal = false;
            if (!controller.signal.aborted) {
                // A send that never reached the computer: said at once, not
                // after the probe raises the line (up to its eight seconds),
                // and never as "The request failed.".
                failedUnreached = !full.trim() && (isUnreached(e) || serverDown());
                failed = failedUnreached
                    ? tr("Couldn't reach your computer, so this wasn't sent.")
                    : failureText(e, tr("The request failed."));
                failedNoModel = e?.noModel === true;
                failedRecord = failedUnreached ? null : e?.failure ?? null;
                missing = Array.isArray(e?.data?.missing) ? e.data.missing.map(Number) : [];
            }
        } finally {
            // The last of the trace, before the turn becomes a message or is dropped.
            reasoningPaint.flush();
            abortRef.current = null;
            setStreaming(false);
            setStreamed('');
            setStreamingId(null);
            setNote('');
            // NOT cleared here: the rows are handed to the message this turn
            // becomes, below, and clearing them first would blank the list for
            // a frame between the stream ending and the message arriving.

            // The socket died under a turn the server had already taken on —
            // the phone went to the background, the network changed, the
            // stream went quiet. The answer keeps being written on the server,
            // so what arrived is not appended as if it were the whole answer
            // (with its half-drawn diagram). The task is released for the
            // follow-up effect below, which re-attaches (the server replays
            // what it has, then streams the rest) or, if it has already
            // finished, reads the persisted turn from history.
            const dropped = !terminal && !controller.signal.aborted && taskId != null;
            if (liveTaskRef.current === taskId) liveTaskRef.current = null;
            // Stopped with something said: offer to carry on from there.
            if (stopped && full.trim()) setStoppedPartial(true);
            refreshList();
            if (dropped && taskId) {
                attachedRef.current.delete(taskId);
                setReasoningByMsg(prev => { const next = { ...prev }; delete next[assistantId]; return next; });
                // A turn still running is followed again, and that follow says
                // its answer; one that finished meanwhile arrives only here.
                const lost = taskId;
                // Finished meanwhile: the stored answer is this turn's, fresh
                // like one that arrived on the socket, so a setting it changes
                // is applied once (with Undo) rather than only stated.
                pendingFreshRef.current = { taskId: lost, afterId: knownBefore, question: message };
                loadHistory().then(rows => {
                    const last = rows?.[rows.length - 1];
                    const task = useStore.getState().aiTasks.find(t => t.id === lost);
                    if (task?.status === 'done' && last?.role === 'assistant' && last.content) say(last.content);
                }).catch(() => { });
            } else if (full.trim() || changesOf(settledActions ?? actionsRef.current).length) {
                // Stored RAW, markers and all — exactly what the server persists,
                // so this message and the same one re-read from history resolve
                // their buttons through one code path. Display strips them.
                // Under the id the reasoning has been accumulating against, so
                // the trace stays attached to the answer it produced.
                freshIdsRef.current.add(assistantId);
                if (savedId != null) {
                    dbIdRef.current.set(assistantId, savedId);
                    // The turn is fresh under BOTH ids. Any history reload —
                    // and the panel re-reads history on every return to the
                    // foreground — replaces this message with its saved row,
                    // whose id is the database's; marked fresh only under the
                    // synthetic id, the same answer would come back with
                    // autoBuild off, and a scene brief not yet drawn would show
                    // as "not drawn" when the learner switched tabs and back.
                    freshIdsRef.current.add(savedId);
                }
                // Read NOW, not inside the updater: React runs that later, after
                // the `trackActions([])` below has emptied the ref, and the
                // finished answer would arrive with no lookup rows until
                // something re-read the history.
                const looked = actionsRef.current;
                // Assigned inside the onDone callback, which TS cannot see from
                // here — it would narrow both to their `null` initialisers.
                const settledText = settled as string | null;
                const settledRows = settledActions as AiAction[] | null;
                const settledPics = settledPhotos as ChatPhoto[] | null;
                const settledCites = settledCitations as Citation[] | null;
                const stored = !!settledText?.trim() || (!full.trim() && !!settledRows);
                setMessages(prev => [...prev, {
                    id: assistantId, role: 'assistant',
                    content: stored ? settledText ?? '' : full,
                    // What it looked up rides with it, so the rows stay exactly
                    // where they were rather than disappearing at the moment
                    // the answer lands. A history reload replaces this message
                    // with the stored row, which carries the same list. The
                    // stored rows go with the stored text, the streamed with
                    // the streamed — never one of each.
                    actions: stored && settledRows ? settledRows : (looked.length ? looked : null),
                    ...wroteIt,
                    ...(stored && settledPics?.length ? { photos: settledPics } : {}),
                    ...(stored && settledCites?.length ? { citations: settledCites } : {}),
                    created_at: new Date().toISOString(),
                } as ChatMessage]);
                say(stored && settledText ? settledText : full);
                trackActions([]);
            } else if (failed) {
                // Nothing came back, so the turn did not happen: drop the
                // optimistic bubble (leaving it makes an unanswered question
                // look asked), hand the text back, and say why IN THE PANEL:
                // on a phone the drawer covers the whole screen, so a toast
                // would leave the send looking as if it did nothing.
                // A turn the server refused outright (its error frame, no text)
                // keeps its question in the log beside the card, as a followed
                // turn's failure does; only a request that never reached the
                // server takes the question back to the composer. A question
                // sent again from its card stays in the log either way, with
                // its own files: the composer may hold a newer draft. A pressed
                // answer always leaves the log, so its buttons are live again.
                // A question asked again under its stored row added no bubble
                // of its own: the stored one stays, whatever the failure.
                const keptInLog = !keepComposer && (terminal || !fromComposer);
                if (!asksAgain) {
                    if (keptInLog) splicedUserIdsRef.current.set(userId, message);
                    else setMessages(prev => prev.filter(m => m.content !== message || m.role !== 'user' || m.id !== userId));
                }
                // The trace goes with it. The server drops its own copy of an
                // unanswered turn for the same reason (runChatTurn), so keeping
                // ours would leave a reasoning panel hanging under no question.
                setReasoningByMsg(prev => { const next = { ...prev }; delete next[assistantId]; return next; });
                trackActions([]);
                // A pressed answer never left the composer: its button is back
                // with the question, and the draft and files there stay theirs.
                // A newer draft typed while this one was out keeps the box, so
                // this text did NOT go back: its card keeps Try again.
                const inBox = fromComposer && !terminal && !keepComposer && !inputNow.current.trim();
                if (fromComposer && !terminal) {
                    setInput(cur => {
                        if (cur.trim()) return cur;
                        untypedRef.current = sentUntyped;
                        return message;
                    });
                    composerRef.current.restore(sentFiles, missing);
                }
                // A question kept in the log keeps its files for Try again; one
                // the server no longer holds is not sent again.
                const keptFiles = keptInLog ? sentFiles.filter(f => f.server && !missing.includes(f.server.id)) : undefined;
                // The ref at once, not at the next render: a history load
                // started below, or already on its way, reads it to keep the
                // question in the log.
                // No answer from the computer, and the text is back where Send
                // takes it: no card. The line under the header says why, and
                // Send and the suggestions are greyed out until it can answer,
                // as every other control that needs the computer is.
                if (failedUnreached && (inBox || keepComposer)) setTurnError(turnErrorRef.current = null);
                else setTurnError(turnErrorRef.current = { message: failed, failure: failedRecord, text: message, keptIn: keepComposer ? 'choices' : keptInLog ? 'chat' : undefined, files: keptFiles, untyped: sentUntyped, unreached: failedUnreached, noModel: failedNoModel });
                if (startedNew) switchTo(null);
            }
            // Stopped before a word came back: the server dropped the question
            // with the empty turn (runChatTurn), so the history is read again
            // rather than leaving its bubble standing, and a pressed answer's
            // buttons come back under the question it was asked under.
            const unanswered = !dropped && !failed && !full.trim();
            // Not answered here, and nothing was read meanwhile: still unread.
            if (wasUnread && !startedNew && (dropped || !full.trim()) && shownLoadRef.current === sentSeq) unreadRef.current = true;
            // What the outdated load came to read; a dropped turn reads it above.
            if (outdated && !dropped) loadHistory().catch(() => { });
            else if (unanswered) loadHistory().catch(() => { });
            // A question asked again added no bubble, trusting the stored one;
            // if that row was answered meanwhile (another device), the server
            // stored a new question, so the log is read to show what it holds.
            else if (asksAgain && !dropped) loadHistory().catch(() => { });
        }
    }, [streaming, loadHistory, trackActions, switchTo, refreshList, say, tr]);

    // The model cannot answer, and the panel knows it before anything is
    // typed: AI turned off, or no model on the list a chat turn reads (the
    // server's `chatReady`, so a job with its own model is not held by an empty
    // main model). Every way to send waits, greyed, under the notice that says
    // why, instead of failing after the press. The computer known gone holds
    // it too (the line says why, in the panel when it covers the header), and
    // lets go the moment the computer answers again.
    const cannotAnswer = status?.chatReady === false || down;

    // The question search handed over goes out by itself, once the panel knows
    // which conversation it joins and that a model can answer (a reopened
    // panel waits for a new answer to that; an open one asks every minute).
    // One that cannot go now (no model, the check failed, the conversation
    // could not be read, an answer still running, here or elsewhere, or files
    // that joined it) stays in the box for Send, and never leaves later by
    // itself.
    const turnRunning = streaming || chatTaskRunning;
    // A talk holds the conversation it was started in: what is said goes there.
    const talkPhase = useTalk(s => s.phase);
    const talking = talkPhase !== 'idle';
    const holdsFiles = composer.busy || composer.ready.length > 0 || composer.failed.length > 0;
    useEffect(() => {
        if (asking === null) return;
        const mine = open && input === asking && !holdsFiles;
        if (mine && !turnRunning && (loadingHistory || checking || talkPhase === 'starting')) return;
        setAsking(null);
        if (mine && !unreadRef.current && status && !statusStale && !cannotAnswer && !turnRunning && !talking) withModel(() => send(asking));
        // Asked while a talk goes on: the tutor in it answers, or a paused one says so and holds it in its field.
        else if (mine && talking) void askInTalk(asking).then(said => { if (said) setInput(now => (now === asking ? '' : now)); });
    }, [asking, open, input, holdsFiles, loadingHistory, status, statusStale, checking, cannotAnswer, turnRunning, talkPhase, talking, send]);

    // Coming back to the app re-reads the conversation. A phone suspends the
    // page while another app is in front; whatever this panel showed at that
    // moment is what it still shows on return, and the server has moved on
    // (a turn finished, a visual was drawn and cached). Not while a turn is
    // streaming here — that socket has its own stale watchdog (api.ts) and
    // the task follow-up above.
    useEffect(() => {
        if (!open) return;
        const onVisible = () => {
            if (document.visibilityState !== 'visible' || streaming) return;
            loadHistory().catch(() => { });
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, [open, streaming, loadHistory]);

    // A message of the conversation on screen was rewritten in place (a visual
    // repaired and written back, here or on another device): re-read it, or this
    // window keeps drawing the broken spec until a reload. Same exception as
    // above for a turn streaming here. A change heard while the panel is closed
    // (it stays mounted) or busy waits for it, and is read once: the counter
    // remembers the last change handled, so open/streaming flipping again
    // reloads nothing. Several changes may arrive meanwhile, the last about
    // another conversation, so ask whether THIS one changed since. A read that
    // fails leaves its change unread, so the next open or turn end retries it.
    const chatChange = useStore(s => s.chatChange);
    const handledChatChangeRef = useRef(0);
    useEffect(() => {
        if (!open || streaming || !chatChange) return;
        if (chatChange.n === handledChatChangeRef.current) return;
        const since = handledChatChangeRef.current;
        handledChatChangeRef.current = chatChange.n;
        const shown = conversationIdRef.current;
        if (shown == null || (chatChange.at[shown] ?? 0) <= since) return;
        loadHistory().catch(() => {
            handledChatChangeRef.current = Math.min(handledChatChangeRef.current, since);
        });
    }, [chatChange, open, streaming, loadHistory]);

    // Stop CANCELS the turn on the server, which keeps what was written and
    // ends the stream with a `cancelled` frame. Aborting the socket alone only
    // detached this panel while the model went on writing an answer nobody
    // had asked to finish. The local abort is the fallback when the cancel
    // call itself fails, or before the server has named the task.
    const stop = () => {
        const id = liveTaskRef.current;
        if (id) api.cancelTask(id).catch(() => abortRef.current?.abort());
        else abortRef.current?.abort();
    };

    /** Everything on screen that belongs to one conversation, cleared before showing another. */
    const resetView = () => {
        setMessages([]);
        setReasoningByMsg({});
        setReasoningOpen({});
        userToggledReasoningRef.current.clear();
        splicedUserIdsRef.current.clear();
        sentRef.current = null;
        setTurnError(null);
        setStoppedPartial(false);
        setShowList(false);
        jumpToRef.current = null;
        setFoundWords(null);
        scroll.toTop();
    };

    const newChat = () => {
        if (streaming) return;
        setAsking(null);
        switchTo(null);
        resetView();
        if (typingIsCheap()) requestAnimationFrame(() => inputRef.current?.focus());
    };

    // The talk's own conversation comes on screen when it starts, and is read
    // again as each turn is stored: the rows then replace the spoken words
    // under them (TalkLog). A panel that was closed meanwhile catches up when
    // it opens. An answer still being written here finishes first.
    const talkBegun = useTalk(s => s.begun);
    const talkKept = useTalk(s => s.kept);
    const talkConversation = useTalk(s => s.conversationId);
    const talkTopic = useTalkTopic();
    /** From the first word until the line saying what it cost is put away. */
    const talkOnScreen = useTalk(s => s.phase !== 'idle' || s.over !== null) && talkConversation === conversationId;
    /** Words of a talk stand in the log: what a new chat says of itself does not belong around them. */
    const talkWords = useTalk(s => s.turns.length > 0) && talkOnScreen;
    const talkSeenRef = useRef<{ begun: number; kept: number; conversation: number | null }>({ begun: 0, kept: 0, conversation: null });
    /** The reader is at the end of the log, so the talk keeps the newest words in sight; scrolled up, it leaves them where they are. */
    const followTalkRef = useRef(true);
    const showTalk = useRef<() => void>(() => { });
    showTalk.current = () => {
        const seen = talkSeenRef.current;
        const begun = seen.begun !== talkBegun;
        if (!begun && seen.kept === talkKept) return;
        talkSeenRef.current = { begun: talkBegun, kept: talkKept, conversation: talkConversation };
        // Once it is over the learner may be reading another conversation: that one stays.
        if (!begun && !talking && conversationIdRef.current !== seen.conversation) return;
        if (begun) followTalkRef.current = true;
        if (begun ? (talkConversation === null || talkConversation !== conversationIdRef.current) : talkConversation !== conversationIdRef.current) {
            setAsking(null);
            switchTo(talkConversation);
            // The first words made the conversation: what is on screen is it already.
            if (begun) resetView();
        }
        if (begun) { setShowList(false); setStoppedPartial(false); }
        if (talkConversation !== null) loadHistory().catch(() => { /* the spoken words stay on screen, and the next turn reads again */ });
    };
    useEffect(() => { if (open && !streaming) showTalk.current(); }, [open, streaming, talkBegun, talkKept]);
    const keepTalkInSight = useCallback(() => { if (followTalkRef.current) scroll.toBottom(); }, [scroll]);
    // Read back rows are taller than the spoken words they replace (their sources).
    useLayoutEffect(() => { if (talkOnScreen) keepTalkInSight(); }, [talkOnScreen, talking, messages, keepTalkInSight]);
    // The bar under the log grows and shrinks with what it says: the newest
    // words stay above it.
    useEffect(() => {
        const log = scroll.ref.current;
        if (!open || !talkOnScreen || !log || typeof ResizeObserver === 'undefined') return;
        const watch = new ResizeObserver(keepTalkInSight);
        watch.observe(log);
        return () => watch.disconnect();
    }, [open, docked, talkOnScreen, scroll, keepTalkInSight]);
    // The bar takes the message box's place and gives it back: focus that was
    // in the one that went does not fall out of the panel.
    const talkBarRef = useRef<HTMLDivElement>(null);
    const wasTalking = useRef(false);
    useEffect(() => {
        if (wasTalking.current === talking) return;
        wasTalking.current = talking;
        // Typed to the tutor and never sent: it waits in the message box instead.
        const { text: typed, said } = talking ? { text: '', said: null } : takeTalkDraft();
        if (typed) setInput(now => (now.trim() ? `${now}\n\n${typed}` : typed));
        // The tutor did get it: it is not offered a second time, unless it was changed here since.
        void said?.then(yes => { if (yes) setInput(now => (now === typed ? '' : now.endsWith(`\n\n${typed}`) ? now.slice(0, -typed.length - 2) : now)); });
        if (!open || (document.activeElement && document.activeElement !== document.body)) return;
        if (talking) talkBarRef.current?.focus({ preventScroll: true });
        else if (typingIsCheap()) inputRef.current?.focus({ preventScroll: true });
    }, [talking, open, inputRef]);
    const heldIds = useMemo(() => new Set(messages.map(m => m.id)), [messages]);

    const openConversation = (c: Pick<ChatConversation, 'id'>, messageId?: number) => {
        if (streaming) return;
        // Only the talk itself brings the view to its newest words, not coming back to it later.
        if (!talking) followTalkRef.current = false;
        // A question still waiting to go was asked of the conversation before this one.
        setAsking(null);
        // Opened from a search's answer: the words of the answer on screen (a
        // newer query may still be on its way) are marked where they stand.
        // The whole list shown after a failed search marks nothing.
        const shownAnswer = searchQuery.trim() && searchFailedQ !== searchQuery.trim() ? searchFound : null;
        const searched = shownAnswer ? queryParts(shownAnswer.q) : [];
        if (c.id === conversationIdRef.current) {
            jumpToRef.current = messageId ?? null;
            setFoundWords(searched.length ? searched : null);
            setShowList(false);
            // A message sent this session is drawn under a stand-in id until
            // the conversation is read back; read it back to jump to it.
            // One whose first read failed is read again.
            if (unreadRef.current || (messageId != null && !messagesRef.current.some(m => (dbIdRef.current.get(m.id) ?? m.id) === messageId))) {
                setLoadingHistory(true);
                loadHistory(c.id)
                    .catch(e => {
                        addToast('error', tr("Could not open the conversation"), e.message);
                        // The found message is not on screen: no jump, no marks
                        // on a history that does not hold it.
                        if (conversationIdRef.current !== c.id) return;
                        jumpToRef.current = null;
                        setFoundWords(null);
                    })
                    .finally(() => setLoadingHistory(false));
            }
            return;
        }
        // What was on screen, put back if this one cannot be read: left
        // pointing at a conversation it could not show, the panel would send
        // the next message into it under an empty view. While another open is
        // still loading, nothing real is on screen yet: a failure then leaves
        // a new chat, which is what the empty view says.
        const shownBefore = !loadingHistory;
        const prevId = shownBefore ? conversationIdRef.current : null;
        const prevMessages = shownBefore ? messagesRef.current : [];
        const prevReasoning = shownBefore ? reasoningByMsg : {};
        const prevError = shownBefore ? turnError : null;
        const prevStopped = shownBefore && stoppedPartial;
        const prevUnread = shownBefore && unreadRef.current;
        const pick = ++pickRef.current;
        switchTo(c.id);
        unreadRef.current = true;
        resetView();
        jumpToRef.current = messageId ?? null;
        setFoundWords(searched.length ? searched : null);
        setLoadingHistory(true);
        loadHistory(c.id)
            .catch(e => {
                addToast('error', tr("Could not open the conversation"), e.message);
                // Picked again, read or written to meanwhile: it stays.
                if (pickRef.current !== pick || conversationIdRef.current !== c.id || !unreadRef.current) return;
                // One asked meanwhile was for the conversation that did not open.
                setAsking(null);
                switchTo(prevId);
                unreadRef.current = prevId != null && prevUnread;
                messagesRef.current = prevMessages;
                setMessages(prevMessages);
                setFoundWords(null);
                setReasoningByMsg(prevReasoning);
                setTurnError(prevError);
                setStoppedPartial(prevStopped);
            })
            .finally(() => setLoadingHistory(false));
    };

    // Changes the tutor prepared in a talk: the talk's floating control speaks of each until its answer is in view
    // here, and its press brings the conversation up.
    const prepared = useTalk(s => s.prepared);
    const bringPrepared = useTalk(s => s.showPrepared);
    const covered = useAssistantCovered();
    const inSight = open && !covered && !showList;
    /** Their answers in the conversation on screen, oldest first. */
    const preparedHere = useMemo(() => prepared.filter(b => b.in === conversationId).map(b => b.id), [prepared, conversationId]);
    // Those that came while the learner could not see them (the assistant closed or covered, on its list or another
    // conversation): more may have been said since, so the first of them is what opens.
    const missedRef = useRef(new Set<number>());
    /** Those that were on this conversation with nothing over it: known here, read or not. */
    const metRef = useRef(new Set<number>());
    /** The newest that was brought up as it came. */
    const followedRef = useRef(0);
    /** The answer to keep in sight (null for the log's end): its box grows after it is drawn (a card says what its
     *  check found), so the button at its foot stays until the reader touches the log. */
    const [boxShown, setBoxShown] = useState<{ in: number; row: number | null } | null>(null);
    /** One is to be brought up and the log has not moved yet: a frame drawn now shows where it was left, so nothing in it is seen. */
    const movingRef = useRef(false);
    // Before the next frame, which looks at what is in view: at the log's old place that may be the newest.
    useLayoutEffect(() => {
        const away = (b: { in: number }) => conversationId !== null && b.in !== conversationId;
        // One that came in sight is not missed for a dialog over it since (a photo opened from the log).
        if (!open || showList) metRef.current.clear();
        for (const b of prepared) {
            if (away(b) || (!inSight && !metRef.current.has(b.id))) missedRef.current.add(b.id);
            else metRef.current.add(b.id);
        }
        for (const id of metRef.current) if (!prepared.some(b => b.id === id && !away(b))) metRef.current.delete(id);
        if (!open || covered || streaming || loadingHistory || !prepared.length) return;
        if (!preparedHere.length) {
            if (!bringPrepared || talking) return;
            useTalk.setState({ showPrepared: false });
            openConversation({ id: prepared[prepared.length - 1].in });
            return;
        }
        if (bringPrepared) { useTalk.setState({ showPrepared: false }); setShowList(false); }
        if (showList) return;
        const missed = preparedHere.find(id => missedRef.current.has(id));
        const newest = preparedHere[preparedHere.length - 1];
        for (const id of preparedHere) missedRef.current.delete(id);
        if (missed !== undefined) { movingRef.current = true; setBoxShown({ in: conversationId!, row: missed }); }
        // Scrolled up in what was said, the reader is left where they are.
        else if (newest > followedRef.current && followTalkRef.current) setBoxShown({ in: conversationId!, row: null });
        // The newest left may be an older one, once the last was seen.
        followedRef.current = Math.max(followedRef.current, newest);
    }, [open, covered, inSight, streaming, prepared, preparedHere, bringPrepared, conversationId, showList, loadingHistory, talking]);
    useEffect(() => {
        if (!boxShown) return;
        movingRef.current = false;
        // Away from it, or on to the next question: it has been seen.
        if (!open || streaming || showList || boxShown.in !== conversationId) { setBoxShown(null); return; }
        return scroll.holdBottom(boxShown.row === null ? undefined : `[data-message-id="${boxShown.row}"]`, () => setBoxShown(null));
    }, [boxShown, open, streaming, showList, conversationId, docked, scroll]);
    // Closed again before it could go there: a later opening is for something else.
    const wasOpenRef = useRef(open);
    useEffect(() => {
        if (wasOpenRef.current && !open) useTalk.setState({ showPrepared: false });
        wasOpenRef.current = open;
    }, [open]);
    // Seen is a box that stands in the view to its foot, where its button is; what is under it in the answer (read
    // aloud, copy) does not count.
    useEffect(() => {
        const log = scroll.ref.current;
        const content = scroll.contentRef.current;
        if (!inSight || loadingHistory || !preparedHere.length || !log || !content) return;
        const look = () => {
            if (movingRef.current) return;
            const view = log.getBoundingClientRect();
            preparedSeen(preparedHere.filter(id => {
                const row = content.querySelector(`[data-message-id="${id}"]`);
                const box = (row?.querySelector('[data-answer-foot]')?.previousElementSibling ?? row)?.getBoundingClientRect();
                return box && box.bottom >= view.top + BUTTON_PX && box.bottom <= view.bottom + 8;
            }));
        };
        // From the next frame: by then the log stands where it is brought or was left, and a page in the background draws none.
        const first = requestAnimationFrame(look);
        log.addEventListener('scroll', look, { passive: true });
        const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look);
        watch?.observe(content);
        return () => { cancelAnimationFrame(first); log.removeEventListener('scroll', look); watch?.disconnect(); };
    }, [inSight, loadingHistory, preparedHere, messages, boxShown, docked, scroll]);
    // The conversation on screen was read before they were stored, or could not be read since: once more, and what
    // is still not in it was deleted.
    const soughtRef = useRef(new Set<number>());
    useEffect(() => {
        if (!inSight) soughtRef.current.clear();
        if (!inSight || loadingHistory || streaming || talking) return;
        const lacking = preparedHere.filter(id => !heldIds.has(id) && !soughtRef.current.has(id));
        if (!lacking.length) return;
        for (const id of lacking) soughtRef.current.add(id);
        const reading = loadHistory(conversationId);
        const seq = loadSeqRef.current;
        reading
            .then(rows => {
                if (rows && loadSeqRef.current === seq) preparedSeen(lacking.filter(id => !rows.some(m => m.id === id)));
                // A question went out or it was read again meanwhile: these rows may be older, so it is looked up again.
                else for (const id of lacking) soughtRef.current.delete(id);
            })
            .catch(() => { /* read again when the assistant is next opened */ });
    }, [inSight, loadingHistory, streaming, talking, preparedHere, heldIds, conversationId, loadHistory]);

    /** True once it is gone. Asked already, in the row itself (ConversationDeleteAsk). */
    const removeConversation = async (c: ChatConversation): Promise<boolean> => {
        if (streaming) return false;
        // A question waiting to go into it stays in the box.
        if (c.id === conversationIdRef.current) setAsking(null);
        try {
            await api.deleteConversation(c.id);
            forgetPreparedIn(c.id);
            setConversations(prev => prev.filter(x => x.id !== c.id));
            setSearchFound(prev => (prev ? { ...prev, rows: prev.rows.filter(x => x.id !== c.id) } : prev));
            if (c.id === conversationIdRef.current) { switchTo(null); resetView(); setShowList(true); }
            return true;
        } catch (e: any) {
            addToast('error', tr("Could not delete the conversation"), e.message);
            return false;
        }
    };

    // Clamped so the panel can never eat the page it exists to sit beside.
    const resizeBy = (delta: number) => {
        const next = width + delta;
        onResize(Math.max(MIN_WIDTH, Math.min(next, Math.round(window.innerWidth * 0.6))));
    };

    // Drag the panel's edge to set its width. Docked only: as an overlay the
    // panel already owns the whole screen, and there is nothing beside it to
    // trade width with.
    const startResize = (e: React.PointerEvent) => {
        if (!docked) return;
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = width;
        // The panel docks at the line's end: the right, or the left in right to left.
        const sign = isRtl() ? -1 : 1;
        const onMove = (ev: PointerEvent) => {
            // Dragging towards the page widens the panel, so the delta is inverted.
            const next = startWidth + sign * (startX - ev.clientX);
            onResize(Math.max(MIN_WIDTH, Math.min(next, Math.round(window.innerWidth * 0.6))));
        };
        // A cancel ends the drag too: a touch the browser takes over for a
        // scroll or a gesture sends pointercancel and never a pointerup.
        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    };

    // Closing on a backdrop tap is right; closing on the END of a text-selection
    // drag is not — and on a phone that is the same click. Selecting a formula
    // out of an answer means long-pressing inside the panel and dragging a
    // handle, which very often lifts over the backdrop and would shut the
    // drawer and kill the selection. Shared with Modal and the notes preview,
    // which have the identical problem.
    //
    // Declared ABOVE the `!open` early return: it is a hook, and sitting below
    // the return made the number of hooks this component runs depend on `open`.
    const backdrop = useTapGuard(onClose, true);

    if (!open) return null;

    // Markers are stripped for display but the stored history may still contain
    // them (a turn persisted server-side keeps the raw text).
    // Both marker families come out before anything is displayed or copied —
    // they are instructions to this app and mean nothing anywhere else.
    // Every marker out before the text is read. Grounding markers are normally
    // resolved server-side into the documents they cited, so this is the safety
    // net for the ones that are not: a turn still streaming, and any turn whose
    // sources went missing.
    // `streaming` is passed to the marker splitters because mid-stream a marker
    // may be half-arrived. One body function carries both the streamed turn and
    // its settled row, because they are the SAME element — see the splice above
    // the message map.
    // `splitTutorActions` is for stored conversations that carry the
    // `[[mastery-check]]` / `[[next-topic]]` markers of the per-topic tutor;
    // nothing draws them any more.
    // The answers offered under a question come out last: drawn as buttons
    // below the answer, or put back as a list when they are not buttons.
    // `buttons` false: an earlier piece of the same message gave the buttons,
    // so a block here is a list.
    const renderBody = (content: string, streaming = false, buttons = true) =>
        stripCitationMarkers(splitChoices(splitWriteBlocks(splitChecks(splitSettingChanges(splitDestinations(
            splitOpenTargets(splitTutorActions(withoutPhotoDrafts(content, streaming), streaming).body, streaming).body, streaming).body, streaming).body, streaming).body, streaming).body, streaming, buttons).body);

    // Every file this conversation holds, by id: what a `[[img:…]]` in an
    // answer and a prepared Save may name. An id from anywhere else draws nothing.
    const conversationFiles = new Map<number, ChatAttachment>();
    for (const m of messages) for (const a of m.attachments ?? []) conversationFiles.set(a.id, a);

    // Files dropped anywhere on the panel. Only a drag that carries FILES is
    // taken: dragging a selection of text must stay a text drag.
    const dropProps = {
        onDragEnter: (e: React.DragEvent) => {
            if (!isFileDrag(e.dataTransfer?.types)) return;
            dragDepth.current = nextDragDepth(dragDepth.current, 'enter');
            // A talk takes no files: there is no message for them to go with.
            if (!talking) setDragging(true);
        },
        onDragOver: (e: React.DragEvent) => {
            if (!isFileDrag(e.dataTransfer?.types)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = talking ? 'none' : 'copy';
        },
        onDragLeave: (e: React.DragEvent) => {
            if (!isFileDrag(e.dataTransfer?.types)) return;
            dragDepth.current = nextDragDepth(dragDepth.current, 'leave');
            if (dragDepth.current === 0) setDragging(false);
        },
        onDrop: (e: React.DragEvent) => {
            if (!isFileDrag(e.dataTransfer?.types)) return;
            e.preventDefault();
            dragDepth.current = nextDragDepth(dragDepth.current, 'drop');
            setDragging(false);
            // Taken during a turn as well, like the "+" menu and a paste: the
            // file waits in the composer for the next message.
            if (!talking) composer.add(e.dataTransfer.files);
        },
    };

    // Which messages open a new day. Computed once per render over the whole
    // list rather than by comparing against the previous item inside the map,
    // so a streaming turn appended today can't retro-label yesterday's history.
    const dayStarts = new Set<number>();
    let lastDay = '';
    for (const m of messages) {
        const key = dayKey(m.created_at);
        if (key && key !== lastDay) { dayStarts.add(m.id); lastDay = key; }
    }
    // A conversation that is all from today needs no "Today" above it.
    if (dayStarts.size === 1 && lastDay === dayKey(new Date().toISOString())) dayStarts.clear();

    // The in-flight turn is spliced into the list under its reserved id, so
    // when the stream ends the same slot/key hosts the final message and React
    // reconciles in place. As a separate element the turn would be UNMOUNTED at
    // settle while the finished message mounted in the list, and every visual
    // in the answer would redraw from scratch at the moment the answer lands.
    // Spliced once reasoning OR content exists — before that there is nothing
    // to reconcile, and the spinner below stands alone.
    const displayMessages = streaming && streamingId != null && (streamed || reasoningByMsg[streamingId])
        ? [...messages, {
            id: streamingId,
            role: 'assistant' as const,
            content: streamed,
            actions: actions.length ? actions : null,
            created_at: '',
        } as ChatMessage]
        : messages;
    // The model set now stands in for a running turn this screen did not send.
    const marks = modelMarks(displayMessages, streaming ? status?.chatModel ?? null : null);
    // The newest message offers answers to tap: the composer says that typing
    // one's own still works, rather than a line of text saying so.
    const newest = displayMessages.length - 1;
    const newestOffer = newest >= 0 ? splitChoices(displayMessages[newest].content) : null;
    // The same test the message's own buttons pass below (a question left once
    // the body pipeline has run), so the composer never says "or type your
    // own" over a message that shows no buttons.
    const offering = !showList && !!newestOffer && choicesLive(displayMessages, newest, streaming)
        && newestOffer.choices.length > 0 && !!renderBody(displayMessages[newest].content).trim();
    // The failed turn was the no-model refusal and nothing is connected still:
    // its card says that alone and carries the connect buttons. Any other
    // failure (a job's own route that broke) keeps its own words and "Try again",
    // and so does this one once the chat job has a model of its own.
    const noModelCard = !!turnError?.noModel && isAINotConnected(status) && status?.chatReady !== true;

    const talkAbout = selectedNodeId != null ? { nodeId: selectedNodeId } : feedFocusItemId != null ? { feedItemId: feedFocusItemId } : null;

    const panel = (
        <aside
            // Docked or not it runs the screen's full height at its right edge.
            className={`relative h-full min-h-0 safe-pt-0 safe-pb-0 safe-pe-0 bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 flex flex-col ${
                docked ? 'shrink-0 border-s' : 'w-full sm:border-s sm:w-[28rem] max-w-full shadow-2xl'
            }`}
            style={docked ? { width } : undefined}
            aria-label={tr("Assistant")}
            {...dropProps}
        >
            {/* A file held over the panel: the whole panel says where it goes.
                Pointer events pass through, so the drop lands on the panel. */}
            {dragging && (
                <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-white/90 dark:bg-slate-800/90 text-center">
                    {/* Its own opaque card: the transcript shows through the
                        veil, and its lines ran straight through the subtitle. */}
                    <div className="mx-6 flex flex-col items-center gap-2 rounded-xl bg-white dark:bg-slate-800 px-6 py-5">
                        <Paperclip className="w-7 h-7 text-accent-fg" aria-hidden="true" />
                        <p className="text-base font-medium text-slate-800 dark:text-slate-100">{tr("Drop to attach")}</p>
                        <p className="text-sm text-slate-500 dark:text-slate-300">{tr("Photos, PDF, Word, Excel, PowerPoint and text files")}</p>
                    </div>
                </div>
            )}
            {/* Resize grip. A hairline that widens its hit area beyond what it
                paints, so it is grabbable without drawing a bar down the page.
                Focusable and arrow-key operable, because a control that only a
                drag can reach doesn't exist for a keyboard. Over the atlas's
                full-screen map (z-30), which ends at the edge the grip straddles. */}
            {docked && (
                <div
                    onPointerDown={startResize}
                    onDoubleClick={() => onResize(DEFAULT_WIDTH)}
                    onKeyDown={e => {
                        const step = e.shiftKey ? 64 : 16;
                        const key = inlineArrow(e.key);
                        if (key === 'ArrowLeft') { e.preventDefault(); resizeBy(step); }
                        else if (key === 'ArrowRight') { e.preventDefault(); resizeBy(-step); }
                        else if (e.key === 'Home') { e.preventDefault(); onResize(DEFAULT_WIDTH); }
                    }}
                    tabIndex={0}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={tr("Resize the assistant")}
                    aria-valuenow={width}
                    title={tr("Drag to resize · double-click to reset")}
                    className="absolute start-0 top-0 bottom-0 -ms-1 w-2 cursor-col-resize z-[31] hover:bg-accent/30 active:bg-accent/50 focus-visible:bg-accent/50 focus:outline-none transition-colors"
                />
            )}

            <AssistantHeader status={status} loading={status ? statusStale : statusLoading}
                about={talking ? `Google Gemini · ${talkTopic || tr("Talk with the tutor")}` : undefined}>
                <div className="flex items-center gap-1 shrink-0">
                    {/* Both lock while a turn streams or a talk runs: what is
                        written or said belongs to the conversation on screen. */}
                    <IconButton
                        size="sm"
                        variant={showList ? 'subtle' : 'quiet'}
                        onClick={() => { if (!showList) refreshList(); setShowList(v => !v); }}
                        disabled={streaming || talking}
                        aria-pressed={showList}
                        label={tr("Conversations")}
                        icon={<History className="w-4 h-4" />}
                    />
                    <IconButton
                        size="sm"
                        onClick={newChat}
                        disabled={streaming || talking || (conversationId == null && messages.length === 0 && !showList)}
                        label={tr("New chat")}
                        icon={<SquarePen className="w-4 h-4" />}
                    />
                    <IconButton
                        size="sm"
                        onClick={onClose}
                        label={tr("Close assistant")}
                        tooltip={false}
                        icon={<X className="w-5 h-5" />}
                    />
                </div>
            </AssistantHeader>
            {/* Over the page (not docked beside it), the panel covers the
                line under the page's header, so it carries its own, in the
                same place: under its header. */}
            {!docked && <ConnectionLine />}

            <div className="sr-only" aria-live="polite">{spoken}</div>
            {/* The log and the one control that floats over it: the log does
                not follow a reply, so text written past its bottom edge needs
                something on screen that says it is there. */}
            <div className="relative flex-1 min-h-0 flex flex-col">
            <div
                ref={scroll.scrollerRef}
                onScroll={talkOnScreen ? e => {
                    const el = e.currentTarget;
                    followTalkRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < TALK_FOLLOWS_PX;
                } : undefined}
                role="log"
                aria-live="off"
                aria-label={tr("Conversation")}
                // Focus lands here (by code only) after an answer pressed by touch
                // or a screen reader: its button is gone, and the composer would
                // raise a phone's keyboard.
                tabIndex={-1}
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 select-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
                {showList ? (
                    <ConversationList
                        conversations={conversations}
                        currentId={conversationId}
                        disabled={streaming}
                        onOpen={openConversation}
                        onDelete={removeConversation}
                        search={{
                            query: searchQuery, setQuery: setSearchQuery, found: searchFound,
                            failed: searchFailedQ != null && searchFailedQ === searchQuery.trim(),
                            retry: () => { setSearchFailedQ(null); setSearchAttempt(n => n + 1); },
                        }}
                    />
                ) : (<div ref={scroll.contentRef} className="space-y-4">
                {loadingHistory && messages.length === 0 && (
                    <div className="flex justify-center py-6">
                        <Loader2 className="w-5 h-5 text-slate-400 animate-spin" />
                    </div>
                )}

                {!loadingHistory && messages.length === 0 && !streaming && !talking && !talkWords && (
                    <div className="text-sm text-slate-500 dark:text-slate-400 space-y-3">
                        <p>
                            {tr("Ask about your day, your backlog, whatever is on screen, or anything you are studying. With a topic open it knows that topic, its notes and its documents.")}
                        </p>
                    </div>
                )}

                {displayMessages.map((m, index) => {
                    // The spliced in-flight turn, or a settled row — the flag is
                    // false for every message loaded from history.
                    const isStreaming = streaming && m.id === streamingId;
                    // One body pipeline for a streamed turn and its settled row,
                    // switched by `isStreaming`.
                    // Buttons need the question they answer: a message that is
                    // only the block shows its answers as a list instead.
                    const offered = m.role === 'assistant' ? splitChoices(m.content).choices : [];
                    const asked = renderBody(m.content, isStreaming);
                    const choices = asked.trim() ? offered : [];
                    const body = choices.length || !offered.length ? asked : renderBody(m.content, isStreaming, false);
                    // The turn in the order it happened: lookups made while the
                    // model was thinking go INSIDE the reasoning panel at their
                    // place, lookups made once the answer had begun go between
                    // its paragraphs (utils/turnTimeline.ts). Rows with no
                    // recorded place stand under the panel and above the answer.
                    const timeline = splitTurnTimeline({ reasoning: reasoningByMsg[m.id], content: m.content, actions: m.actions });
                    // A turn whose whole answer is a card or a change it prepared
                    // said something — the preview is the answer.
                    const writes = splitWriteBlocks(m.content);
                    // The message is drawn in pieces (between lookups and
                    // pictures). The WHOLE message decides whether there are
                    // buttons; a piece may take its block out of the text only
                    // then, and only the first, so the rest are lists and no
                    // answer is ever left out of both.
                    let choicesDrawn = choices.length === 0;
                    // The text of the pieces drawn so far: a repeated sentence is counted from the top.
                    let drawnText = '';
                    const settings = m.role === 'assistant' ? splitSettingChanges(m.content).changes : [];
                    const prepared = choices.length + changesOf(m.actions).length + settings.length + writes.cards.length + writes.reports.length
                        + writes.projects.length + writes.topics.length + writes.outlines.length + writes.links.length + writes.courses.length
                        + writes.shorts.length + writes.wordLists.length + writes.saves.length + writes.wrongs.length + writes.remembers.length + writes.breaks.length + writes.catchUps.length > 0;
                    // The row the server wrote: what a search names, and what
                    // a repair or a report is keyed on.
                    const savedId = dbIdRef.current.get(m.id) ?? m.id;
                    const turnKey = String(savedId);
                    const mark = marks.get(m.id);
                    return (
                    <div key={m.id} className="space-y-4" data-turn-id={m.id} data-message-id={savedId}>
                        {dayStarts.has(m.id) && <DateBlob iso={m.created_at} />}
                        {mark && <ModelMarkLine mark={mark} />}
                        {/* `relative`: "You said:" / "Assistant said:" are
                            `sr-only` (absolute); placed against the turn they
                            stay inside the list's scroller. */}
                        <div className={m.role === 'user' ? 'relative flex justify-end' : 'group relative space-y-3'} data-read-turn>
                            {m.role === 'user' ? (
                                // The files it was sent with sit above the question, as they were attached.
                                <div className="flex flex-col items-end gap-1.5 w-full">
                                    {m.attachments?.length ? <MessageAttachments attachments={m.attachments} /> : null}
                                    {m.content ? (
                                        <p className="max-w-[85%] px-3 py-2 rounded-2xl rounded-ee-sm bg-accent text-white text-body sm:text-sm whitespace-pre-wrap break-words select-text">
                                            {/* Who is speaking, for a screen reader reading the log. */}
                                            <span className="sr-only">{tr("You said:")} </span>
                                            {/* In its own direction: an English question in the Arabic interface. */}
                                            <span dir="auto" className="block">{m.content}</span>
                                        </p>
                                    ) : null}
                                </div>
                            ) : (
                                <>
                                    <span className="sr-only">{tr("Assistant said:")}</span>
                                    {/* What the model worked through before it
                                        answered. Not a character count: a count
                                        says a long turn is alive and nothing
                                        more, and it is the one thing you cannot
                                        read. */}
                                    <ReasoningPanel
                                        text={reasoningByMsg[m.id] || ''}
                                        parts={timeline.reasoning}
                                        lookups={timeline.reasoningLookups}
                                        open={!!reasoningOpen[m.id]}
                                        live={isStreaming && !m.content}
                                        follow={isStreaming}
                                        onToggle={() => toggleReasoning(m.id)}
                                    />
                                    {/* Lookups with no recorded place: UNDER the
                                        reasoning and above the answer. */}
                                    <AiActions actions={timeline.unplaced} />
                                    {body.trim() ? timeline.answer.map((part, i) => {
                                        // Looked up after the answer had begun:
                                        // between the paragraphs it came between.
                                        if (part.kind === 'lookups') return <AiActions key={part.key} actions={part.actions} />;
                                        // Only the last piece can still be arriving.
                                        const arriving = isStreaming && i === timeline.answer.length - 1;
                                        // A picture the answer pointed into is drawn WHERE it
                                        // put it, between its paragraphs (`[[img:…]]`), and
                                        // so is a photo it placed (`[[photo:<id>]]`, stored
                                        // only: a number still arriving is never drawn).
                                        const cut = photoSegments(part.text);
                                        const pieces = cut.flatMap<AnswerSegment | { kind: 'photo'; uuid: string }>((ps, k) => ('photo' in ps
                                            ? [{ kind: 'photo' as const, uuid: ps.photo }]
                                            : splitImageMarkers(ps.text, arriving && k === cut.length - 1).segments));
                                        return (
                                            <Fragment key={part.key}>
                                                {pieces.map((seg, j) => {
                                                    if (seg.kind === 'image') {
                                                        return <AttachmentFigure key={j} marker={seg} attachment={conversationFiles.get(seg.attachmentId)} />;
                                                    }
                                                    if (seg.kind === 'photo') {
                                                        return <ChatPhotoFigure key={seg.uuid} photo={m.photos?.find(p => p.uuid === seg.uuid)} album={m.photos} />;
                                                    }
                                                    const drawn = renderBody(seg.text, arriving && j === pieces.length - 1, !choicesDrawn);
                                                    const shown = settings.length ? plainSettingWords(drawn) : drawn;
                                                    const cited = pieceCitations(m.citations, drawnText, seg.text);
                                                    drawnText += `${seg.text}\n`;
                                                    if (!choicesDrawn && splitChoices(seg.text, arriving && j === pieces.length - 1).choices.length > 0) choicesDrawn = true;
                                                    return shown.trim() ? (
                                                        // A side-by-side card that names a topic offers
                                                        // Add card at settle, as a prepared card does.
                                                        <CompareLabels.Provider key={j} value={labels}>
                                                        <CompareFootContext.Provider value={isStreaming ? null : compareFootFor(turnKey)}>
                                                        <Markdown
                                                            content={shown}
                                                            // `read-answer`: what Read aloud reads.
                                                            className="read-answer text-body leading-7 sm:text-sm sm:leading-6 text-slate-700 dark:text-slate-200 select-text"
                                                            streaming={arriving && j === pieces.length - 1}
                                                            autoRepair={!isStreaming && freshIdsRef.current.has(m.id)}
                                                            autoBuild={!isStreaming && freshIdsRef.current.has(m.id)}
                                                            surface="assistant"
                                                            citations={cited}
                                                            messageId={savedMessageId(m.id)}
                                                            onRepaired={repairHandlerFor(m.id)}
                                                        />
                                                        </CompareFootContext.Provider>
                                                        </CompareLabels.Provider>
                                                    ) : null;
                                                })}
                                            </Fragment>
                                        );
                                    }) : !isStreaming && !prepared && (
                                        // A turn that reasoned and then said nothing
                                        // — a model that looped, or ran out of
                                        // context mid-thought. The row is kept for
                                        // its trace; the answer's absence is said,
                                        // not drawn as an empty gap under a panel.
                                        // Mid-stream the turn has said nothing YET
                                        // — no absence to report there.
                                        <p className="text-sm italic text-slate-500 dark:text-slate-400">
                                            {reasoningByMsg[m.id]
                                                ? tr("The model thought it over but gave no answer.")
                                                : tr("The model gave no answer.")}
                                        </p>
                                    )}
                                    {/* Everything below lands at settle, inside the
                                        surviving element — the streamed turn never
                                        showed these rows while it ran, and showing
                                        them mid-stream would parse half-arrived
                                        markers. */}
                                    {!isStreaming && (
                                        <>
                                            {/* Answers it offered to its own question, right
                                                under it: a press sends one as the learner's
                                                reply, the same as typing it. Only on the
                                                newest message, so a reload draws the same. */}
                                            <ChoiceButtons
                                                choices={choices}
                                                live={!streaming && !talking && choicesLive(displayMessages, index, streaming)}
                                                disabled={cannotAnswer}
                                                onPick={(answer, byKeyboard) => {
                                                    withModel(() => send(answer, { keepComposer: true }));
                                                    // The buttons go with the press: from the keyboard the
                                                    // composer is next, otherwise the conversation, so focus
                                                    // never falls out of the panel.
                                                    if (byKeyboard) inputRef.current?.focus();
                                                    else scroll.ref.current?.focus({ preventScroll: true });
                                                }}
                                            />
                                            {/* Settings and search links it changed on the
                                                server, or prepared for a press there
                                                (server/settingActions.js). */}
                                            <AssistantChanges actions={m.actions} fresh={freshIdsRef.current.has(m.id)} />
                                            {/* Settings this answer changed. Keyed on the TURN,
                                                not the row: the provisional id and the stored
                                                one name the same turn, or a history reload
                                                counts it as a second one. A fresh turn applies;
                                                a re-read one shows where each setting stands,
                                                and so does one the server held: nothing the
                                                learner typed asks for the change (`held`). */}
                                            <SettingChanges
                                                changes={settings}
                                                turnKey={turnKey}
                                                record={!freshIdsRef.current.has(m.id) || m.settings_before == null || !!m.settings_before.held}
                                                stored={m.settings_before}
                                                heldIn={m.settings_before?.held ? savedMessageId(m.id) : undefined}
                                            />
                                            {/* What it PREPARED for the learner to press:
                                                a mastery check, cards
                                                (utils/assistantWrites.ts). Nothing
                                                here happens until they press it. */}
                                            <CheckButtons checks={splitChecks(m.content).checks} labels={labels} />
                                            <PracticeButton practice={splitChecks(m.content).practice} onOpen={() => { if (!docked) onClose(); }} />
                                            <CardProposals cards={writes.cards} labels={labels} turnKey={turnKey} />
                                            {/* An item on their screen it checked and
                                                found wrong: Report sends the same
                                                request the item's own flag does. */}
                                            <WrongProposals wrongs={writes.wrongs} turnKey={turnKey} />
                                            {/* A problem report it drafted: Review opens
                                                Report a problem filled in, and the
                                                learner sends it on GitHub themselves. */}
                                            <ReportProposals reports={writes.reports} turnKey={turnKey} />
                                            {/* Changes to a course or a topic, pages to
                                                keep, a new course: before → after, applied
                                                on the press, with Undo; every value judged
                                                and every card and page checked first. */}
                                            <ProjectChangeProposals projects={writes.projects} turnKey={turnKey} />
                                            <TopicChangeProposals topics={writes.topics} labels={labels} turnKey={turnKey} />
                                            <OutlineProposals outlines={writes.outlines} turnKey={turnKey} />
                                            <LinkProposals links={writes.links} labels={labels} turnKey={turnKey} />
                                            {/* A file from this chat to keep in the library, with
                                                the words the model wrote for it; saved on the press. */}
                                            <SaveProposals
                                                saves={writes.saves}
                                                attachments={conversationFiles}
                                                labels={labels}
                                                turnKey={turnKey}
                                                conversationId={conversationIdRef.current}
                                                onOpen={(projectId, nodeId) => {
                                                    if (nodeId != null) openProjectNode(projectId, nodeId);
                                                    else navigate(`/project/${projectId}`);
                                                    if (!docked) onClose();
                                                }}
                                            />
                                            <CourseDraftProposals
                                                courses={writes.courses}
                                                onOpen={() => { navigate('/projects', { state: { create: true } }); if (!docked) onClose(); }}
                                                onOpenCourse={(projectId) => { navigate(`/project/${projectId}`); if (!docked) onClose(); }}
                                            />
                                            <ShortCourseProposals
                                                shorts={writes.shorts}
                                                attachments={conversationFiles}
                                                turnKey={turnKey}
                                                onOpen={() => { navigate('/projects'); if (!docked) onClose(); }}
                                            />
                                            {/* A list of words to learn: the press makes a
                                                deck, and a task chooses its words. */}
                                            <WordListProposals
                                                lists={writes.wordLists}
                                                turnKey={turnKey}
                                                ready={canStartWordList(status)}
                                                onOpen={(projectId) => { navigate(`/project/${projectId}`); if (!docked) onClose(); }}
                                            />
                                            {/* A sentence they wrote about themselves,
                                                offered for About you: drawn only once
                                                the server found it in their own typed
                                                words and none of the refused kinds. */}
                                            <BreakProposals breaks={writes.breaks} catchUps={writes.catchUps} />
                                            <RememberProposals
                                                remembers={writes.remembers}
                                                turnKey={turnKey}
                                                conversationId={conversationIdRef.current}
                                                onEdit={openAboutYou}
                                            />
                                            {/* Copy the WHOLE answer — the markdown as
                                                written, not the rendered text, so a
                                                pasted formula or table survives. The
                                                `[[open:…]]` markers are stripped: they
                                                are an instruction to this app, and mean
                                                nothing anywhere else. */}
                                            {(body.trim() || prepared) && (writes.breaks.length + writes.catchUps.length === 0 || body.trim().length > 200) && (
                                                <div data-answer-foot="" className="flex items-center gap-1">
                                                    <ReadAloudButton
                                                        find={b => {
                                                            // Every rendered piece of THIS answer, as one text.
                                                            const parts = Array.from(b.closest('[data-read-turn]')?.querySelectorAll<HTMLElement>('.read-answer') ?? []);
                                                            if (!parts.length) return null;
                                                            const box = document.createElement('div');
                                                            for (const p of parts) box.appendChild(p.cloneNode(true));
                                                            return box;
                                                        }}
                                                        className="-ms-2"
                                                    />
                                                    <CopyButton
                                                        text={readableAnswer(m.content, false, m.actions)}
                                                        label={tr("Copy answer")}
                                                        // The icon's own edge on the answer's: the
                                                        // button's padding indented it off the text.
                                                        className={readAloudOn ? '' : '-ms-2'}
                                                        onFailed={() => addToast('error', tr("Could not copy"), tr("Your browser blocked clipboard access."))}
                                                    />
                                                    <ReportItem itemRef={isStreaming ? null : answerRef(savedId)} surface="assistant" />
                                                </div>
                                            )}
                                            {/* Topics this answer pointed at. The ids are its idea;
                                                every word on these buttons came back from the
                                                database, and an id it invented resolves to nothing. */}
                                            <TargetButtons
                                                targets={messageTargets(m.content, labels)}
                                                onOpen={t => { openProjectNode(t.projectId, t.id); if (!docked) onClose(); }}
                                            />
                                            {/* And screens it pointed at. The model named a
                                                key from a fixed list; the label and the route
                                                are the app's, and pressing is the learner's —
                                                an assistant that navigated on its own reading
                                                would move the page out from under them. */}
                                            <DestinationButtons
                                                destinations={splitDestinations(m.content).destinations}
                                                onGo={d => { navigate(d.path); if (!docked) onClose(); }}
                                            />
                                        </>
                                    )}
                                </>
                            )}
                        </div>
                    </div>
                    );
                })}

                {turnError && (
                    <ChatTurnError
                        /* With no model connected the card carries the connect
                            buttons below, so it says the fact alone, not the
                            way to Settings beside a button that goes there. */
                        message={noModelCard ? (modelSetHere() ? tr("The AI can't be reached right now") : tr("No AI model is connected.")) : turnError.message}
                        failure={noModelCard ? null : turnError.failure}
                        unreached={!noModelCard && !!turnError.unreached}
                        /* A followed turn whose question text did not survive in the
                            task's meta has nothing to retry — an empty send would
                            silently do nothing. */
                        retryDisabled={streaming || talking || cannotAnswer || (!turnError.text && (retryFiles ? !retryFiles.length : !composer.ready.length))}
                        onRetry={() => {
                            const t = turnError.text;
                            const tapped = turnError.keptIn === 'choices' || !!turnError.picked;
                            setTurnError(null);
                            // A pressed answer is sent again only while its question
                            // is still the one asked: a newer message (another tab's
                            // turn finishing) asks something else, so the answer
                            // waits in an empty composer for the learner to send.
                            if (turnError.keptIn === 'choices' && !(offering && newestOffer?.choices.includes(t))) {
                                setInput(cur => {
                                    if (cur.trim()) return cur;
                                    untypedRef.current = [t];
                                    return t;
                                });
                                return;
                            }
                            withModel(() => send(t, { keepComposer: tapped, resend: retryFiles, untyped: turnError.untyped }));
                        }}
                        onDismiss={() => setTurnError(null)}
                        /* With no model connected a retry meets the same
                            refusal: the card offers the way to connect one,
                            the same buttons as the notice it stands in for.
                            Where the server sets the model, trying again is all there is. */
                        action={noModelCard && !modelSetHere()
                            ? <ConnectAIActions returnTo={window.location.pathname} onLeave={() => { if (!docked) onClose(); }} />
                            : undefined}
                        onSetUpAI={() => { navigate('/settings#ai'); if (!docked) onClose(); }}
                    />
                )}

                {/* A turn with NOTHING in it yet — no reasoning, no answer — has
                    nothing to reconcile, so the spinner stands alone here until
                    the first frame splices it into the list above. From there
                    the reasoning panel, the answer and its visuals all settle in
                    place when the turn ends, instead of being torn down and
                    redrawn. Or a model that does not report its thinking, where
                    the spinner IS the whole of what can honestly be said. A web
                    search happens BEFORE the model starts and takes seconds, so
                    it says so rather than spending them under a generic
                    "Thinking…". */}
                {streaming && streamingId != null && !streamed && !reasoningByMsg[streamingId] && (
                    <>
                        <AiActions actions={actions} />
                        <p className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            {note || tr("Thinking…")}
                        </p>
                    </>
                )}
                {/* A talk's first words make its conversation: until the panel is on it, they stand in the new chat. */}
                {(talkOnScreen || (talking && conversationId === null)) && !streaming && <TalkLog held={heldIds} onGrow={keepTalkInSight} />}
                </div>)}
            </div>
            {!showList && moreBelow && (
                <div className="pointer-events-none absolute inset-x-0 bottom-3 px-3 flex justify-end">
                    {/* Filled, not the outline: it floats over the text, and
                        an outline shows the line under it. An arrow at the end
                        of the lines, not words in their middle: the words hid
                        the very text they pointed to. */}
                    <IconButton
                        variant="subtle"
                        icon={<ArrowDown />}
                        label={streaming ? tr("Still writing below") : tr("More below")}
                        onClick={scroll.nextPage}
                        className="pointer-events-auto shadow-md"
                    />
                </div>
            )}
            </div>

            <div className="shrink-0 border-t border-slate-200 dark:border-slate-700 p-3 space-y-2 select-none">
                <LostWords className="rounded-lg px-3" />
                <TalkNotice onLeave={() => { if (!docked) onClose(); }} />
                {talking && (
                    <div ref={talkBarRef} tabIndex={-1} className="space-y-3 outline-none">
                        {/* A written answer still coming can be stopped, though its own button is in the box put away. */}
                        {streaming && <ActionLine><Button size="sm" variant="neutral" icon={<Square className="w-4 h-4" aria-hidden="true" />} onClick={stop}>{tr("Stop generating")}</Button></ActionLine>}
                        <TalkBar />
                        <AiDisclosure />
                    </div>
                )}
                {/* Kept while a talk runs, with what was typed in it. */}
                <div className={talking ? 'hidden' : 'space-y-2'}>
                {/* Said BEFORE the learner types, not after a send fails: with AI
                    off the header still names the model, and the first sign of
                    trouble was an error under a question already written. Only
                    on a status the server gave — `null` is "not asked yet".
                    While a failed turn's card says no model is connected and
                    carries the connect buttons, it stands in for this notice;
                    the conversation list hides that card, so the notice is
                    back while the list is open. Nor does it ask for a model
                    the chat job already has on its own list. */}
                {status && !streaming && !isAIUsable(status) && !(status.paused && turnError?.failure?.final && !showList) && !(noModelCard && !showList) && !(isAINotConnected(status) && status.chatReady === true) && (
                    <AIUnavailableNotice
                        status={status}
                        connectHeadline={tr("Connect an AI model so the assistant can answer")}
                        onLeave={() => { if (!docked) onClose(); }}
                    />
                )}
                {stoppedPartial && !streaming && !showList && (
                    <Button
                        size="sm"
                        disabled={cannotAnswer}
                        onClick={() => { const ask = tr("Please continue your previous answer from exactly where you stopped."); withModel(() => send(ask, { untyped: [ask] })); }}
                        title={tr("Ask the AI to continue where it stopped")}
                        icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                    >
                        {tr("Continue generating")}
                    </Button>
                )}
                {/* Not with files attached: a starter pressed then would send
                    the files with a question about something else. */}
                {messages.length === 0 && !talkWords && !streaming && !showList && composer.files.length === 0 && (
                    <div className="flex flex-wrap gap-1.5">
                        {(behind ? [...QUICK_PROMPTS, BEHIND_PROMPT] : QUICK_PROMPTS).map(p => (
                            <Chip key={p} disabled={cannotAnswer} onClick={() => withModel(() => send(tr(p), { untyped: [tr(p)] }))}>
                                {tr(p)}
                            </Chip>
                        ))}
                    </div>
                )}

                {/* The files waiting to go with the next message. */}
                <AttachmentChips
                    files={composer.files}
                    refusals={composer.refusals}
                    unseen={composer.unseen}
                    onRemove={composer.remove}
                    onRetry={composer.retry}
                    onDismissRefusals={composer.dismissRefusals}
                    onOpenSettings={() => { navigate('/settings#ai'); if (!docked) onClose(); }}
                />
                <div className="flex items-end gap-2">
                    {/* The "+": camera, photo library and files on a phone;
                        files and the clipboard on a computer
                        (components/attachments/AttachMenu.tsx). */}
                    <AttachMenu
                        onFiles={composer.add}
                        // A drawing is added to say something about it: the
                        // field is where the question goes. Not on a touch
                        // screen, where focusing it opens the keyboard over
                        // the chip that just arrived.
                        onDrawn={() => { if (hasPhysicalKeyboard()) inputRef.current?.focus({ preventScroll: true }); }}
                        full={composer.files.filter(f => f.state !== 'failed').length >= ATTACH_MAX_FILES}
                    />
                    {/* `select-text` on the field re-arms what the wrapper's
                        `select-none` turned off: Safari and Firefox let an
                        inherited `user-select: none` reach into a textarea's
                        own value. Focus is drawn INSIDE the edge (an inset
                        ring over the accent border, no outline), so the field
                        stays the "+" button's height while typing. The
                        accent border is repeated under `dark:` because
                        `dark:border-slate-600` outranks a bare `focus:`. */}
                    <textarea
                        ref={inputRef}
                        value={input}
                        onChange={e => {
                            if (!e.target.value.trim()) untypedRef.current = [];
                            // Undo or redo can bring back a paste the list
                            // already forgot (cleared, then Ctrl+Z): what it
                            // restores counts as not typed, all of it.
                            const how = (e.nativeEvent as InputEvent).inputType;
                            if (how === 'historyUndo' || how === 'historyRedo') noteUntyped(e.target.value);
                            setInput(e.target.value);
                        }}
                        onKeyDown={e => {
                            // An IME's Enter confirms a conversion; it is not a send
                            // (Safari has already ended it by then, and says 229).
                            // Nor is a key still held down: the Enter that opened this panel from search
                            // would send the question it only filled in.
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); if (e.repeat) return; if (!cannotAnswer) withModel(() => send(input)); }
                        }}
                        // A picture or file on the clipboard (a screenshot, a
                        // file copied in Explorer) is an attachment, not text:
                        // Windows and macOS both hand it over as a file here.
                        // Pasted or dropped TEXT goes in as typed, and is noted
                        // as not theirs: the assistant never offers those words
                        // back for About you.
                        onPaste={e => {
                            const pasted = pastedFiles(e.clipboardData);
                            if (!pasted.length) {
                                noteUntyped(e.clipboardData?.getData('text/plain'));
                                return;
                            }
                            e.preventDefault();
                            composer.add(pasted);
                        }}
                        onDrop={e => {
                            if (isFileDrag(e.dataTransfer?.types)) return;
                            noteUntyped(e.dataTransfer?.getData('text/plain'));
                        }}
                        rows={1}
                        aria-label={tr("Message to the assistant")}
                        placeholder={offering ? tr("Or type your own answer…") : tr("Ask anything…")}
                        className="flex-1 min-w-0 min-h-11 px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-1 focus:ring-inset focus:ring-accent focus:border-accent dark:focus:border-accent transition resize-none select-text"
                    />
                    {/* Talking about the topic on screen, in this conversation (Labs). */}
                    {talkAbout && !streaming && (
                        <TalkButton about={talkAbout} conversationId={conversationId} size="lg" variant="subtle" disabled={turnRunning || loadingHistory} />
                    )}
                    {streaming ? (
                        <IconButton size="lg" variant="subtle" onClick={stop} label={tr("Stop generating")} tooltip={false} icon={<Square className="w-4 h-4" />} />
                    ) : (
                        <IconButton
                            size="lg"
                            variant="primary"
                            onClick={() => withModel(() => send(input))}
                            // Files alone are a message; an upload still running is waited for.
                            // and one that failed holds Send until it is retried or removed.
                            disabled={cannotAnswer || composer.busy || composer.failed.length > 0 || (!input.trim() && !composer.ready.length)}
                            label={composer.busy ? tr("Waiting for the upload to finish")
                                : composer.failed.length ? tr("Try the failed file again, or remove it") : tr("Send")}
                            tooltip={composer.busy || composer.failed.length > 0}
                            icon={<Send className="w-4 h-4" />}
                        />
                    )}
                </div>
                {/* What the learner wrote about themselves reaches every answer
                    here while it has anything in it; said where it applies,
                    with the way to change it. */}
                <AiDisclosure
                    web={webEnabled}
                    lead={aboutYouFilled ? (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap">
                            <UserRound className="w-3 h-3 shrink-0" aria-hidden="true" />
                            {tr("Uses About you")}
                            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                            <button
                                type="button"
                                data-link
                                onClick={openAboutYou}
                                aria-label={tr("Edit About you")}
                                // A 24px-tall hit area that adds no height to
                                // the line: the composer does not move when
                                // About you fills.
                                className={`-my-1.5 inline-flex items-center rounded px-0.5 py-1.5 text-accent-fg hover:underline ${FOCUS_RING}`}
                            >
                                {tr("Edit")}
                            </button>
                        </span>
                    ) : null}
                />
                </div>
            </div>
        </aside>
    );

    // Docked, the panel is just another column of the app frame: no backdrop, no
    // dimming, no focus trap — the page beside it stays fully live, so the
    // learner can scroll a lesson and ask about it in the same breath. Only the
    // overlay form (a phone, where there is no room for two things) is a dialog.
    if (docked) return panel;

    return (
        <div ref={overlayRef} data-assistant-overlay="" tabIndex={-1} className="fixed inset-0 z-50 flex justify-end safe-ps-0 outline-none" role="dialog" aria-modal="true" aria-label={tr("Assistant")}>
            <div className="absolute inset-0 bg-black/50" {...backdrop} aria-hidden="true" />
            {panel}
        </div>
    );
}
