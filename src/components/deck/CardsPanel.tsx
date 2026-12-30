import { useCallback, useEffect, useRef, useState } from 'react';
import {
    Play, Loader2, CheckCircle2, Settings2, CalendarDays, FastForward, Layers, ListOrdered, BookOpen, MonitorOff, Plus,
} from 'lucide-react';
import { api } from '../../api';
import { DashboardSection } from '../dashboard/DashboardSection';
import { useReloadWithAnswers } from '../LoadFailed';
import { useStore } from '../../store';
import type { DeckData, DeckStage } from '../../types';
import GlobalFlashcardReview from '../GlobalFlashcardReview';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/Field';
import NewCard from '../flashcards/NewCard';
import { ContentLang } from '../../utils/contentLang';
import DeckBar from './DeckBar';
import DeckForecast from './DeckForecast';
import DeckStages from './DeckStages';
import WordListWaiting from './WordListWaiting';
import { RetentionButton, RetentionEditor } from './RetentionTarget';
import { fmt } from './deckPalette';
import { fromDevice, sameSource } from '../../offline/fromDevice';
import { useTranslation } from 'react-i18next';
import MarkedText, { marked } from '../ui/MarkedText';

/** How far a "study ahead" session reaches forward. Matches MAX_AHEAD_DAYS on
 *  the server, which clamps it — long enough to make an empty day studiable,
 *  short enough that the learner is still reviewing what they are about to
 *  need rather than being handed the whole deck. */
const AHEAD_DAYS = 14;

/**
 * Everything a project's CARDS need said about them, wherever those cards live.
 *
 * A project does not have to have arrived from Anki to deserve an honest
 * answer about its cards (the split between work owed and new cards allowed,
 * the four states, the forecast), so the panel is the unit and the page it
 * sits on is the caller's business:
 *
 *   * `DeckDashboard` (a project whose content IS cards) shows it with the
 *     stage ladder, as the whole page.
 *   * `StudyDashboard` (a project with topics AND cards) shows it `compact`,
 *     as ONE section beside the plan.
 *
 * Both read the same endpoint and are served by the same queue, so the two
 * screens cannot disagree about the same cards.
 */
export default function CardsPanel({
    projectId, showStages = false, studyNow = false, stageNodeId = null, todayOnly = false, compact = false,
    reloadKey, onSessionEnd, onDeck,
}: {
    projectId: number;
    /**
     * One section instead of three, for a page where the cards are one part of
     * the course: the counts and their button, the collection bar, the forecast
     * and the daily limit under one header. As three full-width sections they
     * printed the same due count four times on one course page ("63 cards due",
     * "63 to review", "63 reviews due in the next 14 days", "Of 63 cards you
     * have studied"), and outside readers counted them. The button is NEUTRAL:
     * that page's one primary is its course stream, which serves these cards too.
     * `showStages` and `todayOnly` have no effect on it.
     */
    compact?: boolean;
    /** Counted again when this changes. Pass something that moves only when
     *  the cards do, never a whole payload object: every refresh of the page
     *  around the panel would cost a deck read. */
    reloadKey?: string | number;
    /** The ladder of stages/topics. The card-only page wants it; a project with
     *  a plan already draws its structure as a tree and a schedule. */
    showStages?: boolean;
    /**
     * Open the review session the moment the cards are counted — what pressing
     * Study means for a project measured in cards (`DeckStudy`). Once per mount.
     * With nothing owed it opens nothing: the "Done for today" block below, with
     * its "Study ahead anyway", is then the answer, exactly as on the Deck tab.
     */
    studyNow?: boolean;
    /** Narrow that first session to one section, as the section's own Play does. */
    stageNodeId?: number | null;
    /** Only the "today" block — the collection, forecast and ladder are the Deck tab's. */
    todayOnly?: boolean;
    /** A session closed: the counts behind pace and progress have moved. */
    onSessionEnd?: () => void;
    /** The deck as just read, for a page that prints its counts too. */
    onDeck?: (deck: DeckData) => void;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const selectNode = useStore(s => s.selectNode);

    const [deck, setDeck] = useState<DeckData | null>(null);
    const [loading, setLoading] = useState(true);
    const [session, setSession] = useState<{ stage: DeckStage | null; ahead?: boolean } | null>(null);
    /** Cards being written by hand, and whether any was. */
    const [writing, setWriting] = useState(false);
    const wrote = useRef(false);
    const [editingLimit, setEditingLimit] = useState(false);
    const [editingRetention, setEditingRetention] = useState(false);
    // Closed the target editor: focus goes back to its button, once. The flag
    // is spent on the commit that mounted the button, or a later remount (the
    // row moves between the owed and the done-for-today blocks when a session
    // ends) would take focus from wherever the learner is by then.
    const [retentionReturn, setRetentionReturn] = useState(false);
    useEffect(() => { if (retentionReturn) setRetentionReturn(false); }, [retentionReturn]);
    const [limitDraft, setLimitDraft] = useState('20');
    // A read that lands while the number is being typed leaves it alone.
    const typingLimit = useRef(false);
    typingLimit.current = editingLimit;
    const autoStarted = useRef(false);
    // Loads can overlap (a session ends while the page around it refreshes):
    // only the newest request may write, or an older count lands last.
    const loadSeq = useRef(0);

    const load = useCallback(async (opts: { silent?: boolean } = {}) => {
        if (projectId == null) return;
        const seq = ++loadSeq.current;
        if (!opts.silent) setLoading(true);
        try {
            const data = await api.getDeck(projectId);
            if (seq !== loadSeq.current) return;
            setDeck(data);
            onDeck?.(data);
            if (!typingLimit.current) setLimitDraft(String(data.newPerDay));
        } catch (e: any) {
            // Read again in the background and the deck is gone: the page is
            // leaving it (Workspace), and an error over it would be noise.
            if (seq === loadSeq.current && !(opts.silent && e.status === 404)) addToast('error', t("Couldn't load these cards"), e.message);
        } finally {
            if (seq === loadSeq.current) setLoading(false);
        }
    }, [projectId, addToast, onDeck]);

    // Left, or turned to another deck: an answer still out belongs to neither.
    useEffect(() => { void load(); return () => { loadSeq.current++; }; }, [load]);
    // The page around the panel saw the cards change (its own count of them
    // moved: a bulk generation, another device, the Refresh button finding
    // new work): recount quietly. The first value is the mount's own load.
    const seenReloadKey = useRef(reloadKey);
    useEffect(() => {
        if (seenReloadKey.current === reloadKey) return;
        seenReloadKey.current = reloadKey;
        void load({ silent: true });
    }, [reloadKey, load]);
    // With no such page around it, a deck this device counted is counted again once the computer is back.
    useReloadWithAnswers(false, reloadKey === undefined && fromDevice(deck), () => { if (reloadKey === undefined) return load({ silent: true }); });
    // This deck's card tasks starting or ending (a word-list run, one a model
    // connection started): read the deck again, so its waiting line and Continue
    // show once the run stops, and the line hides while one runs. Its percent
    // moves with each batch of cards written: a deck fills as it is read.
    const deckTasks = useStore(s => s.aiTasks
        .filter(task => task.kind === 'flashcards' && task.projectId === projectId)
        .map(task => `${task.id}:${task.status === 'queued' || task.status === 'running' ? `on${task.progress?.percent ?? ''}` : 'off'}`)
        .join(','));
    const seenDeckTasks = useRef(deckTasks);
    useEffect(() => {
        if (seenDeckTasks.current === deckTasks) return;
        seenDeckTasks.current = deckTasks;
        void load({ silent: true });
    }, [deckTasks, load]);

    // Study pressed: start on arrival, the way "Study N cards" does — the whole
    // rationed queue, or one section's own queue when a section was chosen.
    useEffect(() => {
        if (!studyNow || autoStarted.current || !deck) return;
        autoStarted.current = true;
        const stage = stageNodeId != null ? deck.stages.find(s => s.nodeId === stageNodeId) ?? null : null;
        if (stage) setSession({ stage });
        else if (deck.dueReviews + deck.newAvailable > 0) setSession({ stage: null });
    }, [studyNow, deck, stageNodeId]);

    const endSession = () => {
        setSession(null);
        void load({ silent: true });
        onSessionEnd?.();
    };

    const saveLimit = async () => {
        const n = Math.max(0, Number.parseInt(limitDraft, 10) || 0);
        try {
            await api.setDeckNewPerDay(projectId, n);
            setEditingLimit(false);
            await load({ silent: true });
        } catch (e: any) {
            addToast('error', t("That wasn't saved"), e.message);
        }
    };

    // The session's cards come from the study queue, never from `/flashcards/due`
    // — see the note on `fetchCards` in GlobalFlashcardReview.
    const fetchQueue = useCallback(async () => {
        const stage = session?.stage;
        // AHEAD_DAYS only applies to a session the learner explicitly asked for.
        const res = await api.getDeckQueue(projectId, {
            ...(stage ? { stage: stage.nodeId } : {}),
            ...(session?.ahead ? { ahead: AHEAD_DAYS } : {}),
        });
        return sameSource(res, res.cards as any[]);
    }, [projectId, session]);

    if (loading && !deck) {
        return (
            <section className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white p-8 shadow-sm dark:border-slate-700 dark:bg-slate-800">
                <Loader2 className="h-6 w-6 animate-spin text-accent-fg" />
            </section>
        );
    }
    if (!deck) return null;

    const owed = deck.dueReviews + deck.newAvailable;
    const nothingLeftEver = deck.totals.new === 0 && deck.dueReviews === 0;

    // The same control appears in both branches of the "anything owed?" split
    // below, so the wiring is written once — two copies can drift apart until
    // one of them saves to nothing.
    const newLimitProps = {
        deck,
        editing: editingLimit,
        draft: limitDraft,
        onDraft: setLimitDraft,
        // Focus goes back to the target button only straight after its own editor.
        onEdit: () => { setRetentionReturn(false); setEditingLimit(true); },
        onSave: saveLimit,
        onCancel: () => { setEditingLimit(false); setLimitDraft(String(deck.newPerDay)); },
    };
    // The course's two dials share one row: how many new cards a day, and how
    // much of what it has met it should still know. One opens at a time.
    const dials = editingRetention ? (
        <RetentionEditor
            // A switch of course remounts it: its draft never saves to the next course.
            key={projectId}
            projectId={projectId}
            value={deck.desiredRetention}
            onDone={saved => { setEditingRetention(false); setRetentionReturn(true); if (saved) void load({ silent: true }); }}
        />
    ) : (
        <NewLimit
            {...newLimitProps}
            trailing={(
                <RetentionButton
                    value={deck.desiredRetention}
                    focusOnMount={retentionReturn}
                    onEdit={() => { setEditingLimit(false); setEditingRetention(true); }}
                />
            )}
        />
    );

    const sessionView = session && (
        <GlobalFlashcardReview
            projectId={projectId}
            fetchCards={fetchQueue}
            title={session.stage ? session.stage.title : deck.project.name}
            onClose={endSession}
            onComplete={endSession}
        />
    );

    // Nothing owed today: what is true instead, and the way to study anyway.
    const nothingOwed = (waiting: string) => (
        <>
            <p className="text-sm text-slate-600 dark:text-slate-300">
                {deck.behind > 0
                    ? waiting
                    : nothingLeftEver
                    ? t("Nothing is due and there are no new cards left to meet. The forecast below says when the deck comes back.")
                    : deck.introducedToday > 0
                        ? t("{{n}} new cards met today, and nothing else is due. Come back tomorrow.", { count: deck.introducedToday, n: fmt(deck.introducedToday) })
                        : t("Nothing is due right now.")}
            </p>
            {/* Offered whenever the deck still holds ANYTHING that can
                be asked here — new cards to meet or reviews that have
                not come round yet. Gating this on `totals.new > 0` alone would
                leave a deck with every card in rotation and
                nothing due until Thursday impossible to open. */}
            {deck.askable > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Button
                        variant="neutral"
                        onClick={() => setSession({ stage: null, ahead: true })}
                        icon={<FastForward className="h-4 w-4" aria-hidden="true" />}
                    >
                        {t("Study ahead anyway")}
                    </Button>
                    <p className="min-w-0 flex-1 basis-60 text-sm text-slate-500 dark:text-slate-400">
                        {t("Brings forward new cards and anything due in the next {{AHEAD_DAYS}} days. Answering early earns a shorter next interval.", { count: AHEAD_DAYS, AHEAD_DAYS })}
                    </p>
                </div>
            )}
        </>
    );

    if (compact) {
        return (
            <>
                {sessionView}
                <DashboardSection icon={Layers} title={t("Cards")}>
                    {owed > 0 ? (
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                            <div className="flex grow-[999] flex-wrap items-baseline gap-x-5 gap-y-2">
                                <Count n={deck.dueReviews} label={t("to review")} tone="accent" small />
                                <Count n={deck.newAvailable} label={t("new today")} tone="sky" small />
                            </div>
                            <ActionLine>
                                <Button
                                    variant="neutral"
                                    onClick={() => setSession({ stage: null })}
                                    icon={<Play className="h-4 w-4" aria-hidden="true" />}
                                >
                                    {t("Study {{fmt}} cards", { count: owed, fmt: fmt(owed) })}
                                </Button>
                            </ActionLine>
                        </div>
                    ) : nothingOwed(t("Cards that ask with a picture or a sound wait for your computer."))}
                    <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-700">
                        <DeckBar totals={deck.totals} matureDays={deck.matureDays} />
                    </div>
                    <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-700">
                        <DeckForecast forecast={deck.forecast} />
                    </div>
                    {dials}
                </DashboardSection>
            </>
        );
    }

    // Not one card yet: "Done for today" and a forecast of nothing would be
    // untrue. What the deck waits for is the page.
    if (deck.totals.cards === 0) {
        const running = !!deck.wordList?.running;
        return (
            <DashboardSection icon={Layers} title={running ? t("Making the deck…") : t("No cards yet")}>
                {deck.wordList && (
                    <WordListWaiting place="alone" projectId={projectId} status={deck.wordList} onStarted={() => void load({ silent: true })} />
                )}
            </DashboardSection>
        );
    }

    return (
        <>
            {sessionView}
            {writing && (
                <ContentLang projectId={projectId}>
                    <NewCard
                        places={deck.stages.filter(s => s.leaf).map((s, _, all) => ({
                            id: s.nodeId,
                            // Two units can each have a "Verbs": then the one it is in tells them apart.
                            title: s.parentTitle && all.some(o => o !== s && o.title === s.title) ? `${s.parentTitle} / ${s.title}` : s.title,
                        }))}
                        startAt={deck.currentStageId}
                        draftKey={`deck.${projectId}`}
                        note={deck.project.name}
                        onAdded={() => { wrote.current = true; }}
                        onRemoved={() => { wrote.current = true; }}
                        onClose={() => {
                            setWriting(false);
                            if (!wrote.current) return;
                            wrote.current = false;
                            void load({ silent: true });
                            onSessionEnd?.();
                        }}
                    />
                </ContentLang>
            )}

            {/* ---- words with no card yet: above the cards there are ---- */}
            {!todayOnly && deck.wordList && deck.wordList.words > 0 && (
                <WordListWaiting place="top" projectId={projectId} status={deck.wordList} cards={deck.totals.cards} onStarted={() => void load({ silent: true })} />
            )}

            {/* ---- today: the one thing to do ------------------------ */}
            {/* The header IS the state ("Cards today", or "Done for today"
                with its tick), in the same shell as the sections around it —
                it was the one headerless card on the overview, with a 40px
                icon centred over the text where every other section has a
                20px one beside its title. */}
            <DashboardSection
                icon={owed > 0 ? BookOpen : deck.behind > 0 ? MonitorOff : CheckCircle2}
                title={owed > 0 ? t("Cards today") : deck.behind > 0 ? t("The cards left here wait for your computer") : nothingLeftEver ? t("Every card is in rotation") : t("Done for today")}
            >
                {owed > 0 ? (
                    <>
                        {/* The counts and the button that clears them share a
                            row, the button at its own width on the right. It
                            was a 582px bar across the card for an 180px label
                            — a control is as wide as what it says. Where it
                            does not fit beside them it goes under and fills
                            that line (`ActionLine`). */}
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
                            <div className="flex grow-[999] flex-wrap items-baseline gap-x-6 gap-y-2">
                                <Count n={deck.dueReviews} label={t("to review")} tone="accent" />
                                <Count n={deck.newAvailable} label={t("new today")} tone="sky" />
                            </div>
                            <ActionLine>
                                <Button
                                    variant="primary"
                                    onClick={() => setSession({ stage: null })}
                                    icon={<Play className="h-4 w-4" aria-hidden="true" />}
                                >
                                    {t("Study {{fmt}} cards", { count: owed, fmt: fmt(owed) })}
                                </Button>
                            </ActionLine>
                        </div>
                        {/* The limit is stated where its consequence is,
                            not buried in Settings: "20 new today" is only
                            meaningful next to the number it produced. */}
                        {dials}
                    </>
                ) : (
                    <div>
                        {nothingOwed(t("They ask with a picture or a sound. You can study them once your computer can be reached."))}
                        {dials}
                    </div>
                )}
            </DashboardSection>

            {!todayOnly && <>
            {/* ---- the state of the collection ---------------------- */}
            {/* Same shell as every section of a project's overview, which
                this panel is part of (`DashboardSection`). */}
            <DashboardSection
                icon={Layers}
                title={t("Your cards")}
                action={deck.stages.some(s => s.leaf) && (
                    <Button size="sm" onClick={() => setWriting(true)} icon={<Plus className="h-4 w-4" aria-hidden="true" />}>{t("New card")}</Button>
                )}
            >
                <DeckBar totals={deck.totals} matureDays={deck.matureDays} />
                {deck.wordList && deck.wordList.words === 0 && (
                    <WordListWaiting projectId={projectId} status={deck.wordList} onStarted={() => void load({ silent: true })} />
                )}
                {deck.reviewed > 0 && (
                    <p className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
                        {/* Not "retention". True retention is the share of
                            reviews answered correctly and needs a review
                            log this app does not keep — so this says the
                            thing that IS known, with its denominator. */}
                        <MarkedText
                            text={t("Never forgotten: {{kept}} of the {{fmt}} cards you have studied.", { count: deck.reviewed, kept: marked(fmt(deck.reviewed - deck.lapsed)), fmt: fmt(deck.reviewed) })}
                            className="font-semibold text-slate-700 dark:text-slate-200"
                        />
                    </p>
                )}
            </DashboardSection>

            {/* ---- forecast ----------------------------------------- */}
            <DashboardSection icon={CalendarDays} title={t("Coming up")}>
                <DeckForecast forecast={deck.forecast} />
            </DashboardSection>

            {/* ---- the ladder --------------------------------------- */}
            {showStages && deck.stages.length > 0 && (
                <DashboardSection
                    icon={ListOrdered}
                    title={deck.stages.length === 1 ? t("This deck") : t("Sections ({{fmt}})", { fmt: fmt(deck.stages.length) })}
                >
                    <p className="-mt-2 mb-4 text-sm text-slate-500 dark:text-slate-400">
                        {t("In the order the deck introduces them. Studying normally works through these on its own — open one to jump ahead.")}
                    </p>
                    <DeckStages
                        stages={deck.stages}
                        currentStageId={deck.currentStageId}
                        onStudy={stage => setSession({ stage })}
                        onOpen={stage => void selectNode(stage.nodeId)}
                    />
                </DashboardSection>
            )}
            </>}
        </>
    );
}

function Count({ n, label, tone, small = false }: { n: number; label: string; tone: 'accent' | 'sky'; small?: boolean }) {
    return (
        <div>
            <p className={`${small ? 'text-2xl' : 'text-4xl'} font-bold tabular-nums ${tone === 'accent' ? 'text-accent-fg' : 'text-sky-700 dark:text-sky-300'}`}>
                {fmt(n)}
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
        </div>
    );
}

/**
 * The daily new-card allowance, edited where its effect is visible.
 *
 * This is the mechanic that makes a 1,500-card collection studiable rather than
 * terrifying, so it is not hidden in Settings behind three taps: it sits under
 * the number it produced, states what it did today, and takes one tap to change.
 */
function NewLimit({ deck, editing, draft, onDraft, onEdit, onSave, onCancel, trailing }: {
    deck: DeckData;
    editing: boolean;
    draft: string;
    onDraft: (v: string) => void;
    onEdit: () => void;
    onSave: () => void;
    onCancel: () => void;
    /** The row's other dial (the recall target), shown at rest only. */
    trailing?: React.ReactNode;
}) {
    const { t } = useTranslation();
    if (editing) {
        return (
            <div className="mt-4 flex items-center justify-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-700">
                <label htmlFor="deck-new-per-day" className="text-sm text-slate-600 dark:text-slate-300">
                    {t("New cards per day")}
                </label>
                <div className="w-24">
                    <TextInput
                        id="deck-new-per-day"
                        type="number"
                        min={0}
                        max={9999}
                        value={draft}
                        onChange={e => onDraft(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') onSave(); if (e.key === 'Escape') onCancel(); }}
                        className="tabular-nums"
                        autoFocus
                    />
                </div>
                <Button variant="quiet" onClick={onCancel}>
                    {t("Cancel")}
                </Button>
                <Button variant="primary" onClick={onSave}>
                    {t("Save")}
                </Button>
            </div>
        );
    }
    // The hairline spans the card; the control under it is as wide as its words.
    // It was the whole 582px strip, so an empty stretch of card either side of
    // the label opened the editor.
    return (
        // The button is the LIMIT, which is what it edits; "met today" is a fact
        // beside it, not part of its name. Glued inside one label they were two
        // keys read as one sentence ("10 new cards a day· 3 met today", no space).
        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-1 border-t border-slate-100 pt-3 dark:border-slate-700">
            <Button
                variant="quiet"
                size="sm"
                onClick={onEdit}
                icon={<Settings2 className="h-3.5 w-3.5" aria-hidden="true" />}
            >
                {t("{{fmt}} new cards a day", { count: deck.newPerDay, fmt: fmt(deck.newPerDay) })}
            </Button>
            {deck.introducedToday > 0 && (
                <span className="text-sm text-slate-500 dark:text-slate-400">
                    {t("· {{fmt}} met today", { count: deck.introducedToday, fmt: fmt(deck.introducedToday) })}
                </span>
            )}
            {trailing}
        </div>
    );
}
