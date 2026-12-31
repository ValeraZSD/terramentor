import { useState, useCallback, useEffect, useLayoutEffect, useRef, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePortalAccent } from '../hooks/usePortalAccent';
import { focusIsLost } from '../utils/a11y';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useInertPage } from '../hooks/useInertPage';
import { useCanHover, usePhysicalKeyboard } from '../utils/platform';
import { comesBackIn, gapInWords } from '../utils/comesBack';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { api } from '../api';
import { Flashcard } from '../types';
import { parseCardMedia } from './CardMedia';
import CardFace from './CardFace';
import FlashcardEditor from './FlashcardEditor';
import { useStore } from '../store';
import { useReviewQueue } from '../hooks/useReviewQueue';
import { useFlashcardKeys } from '../hooks/useFlashcardKeys';
import { useStudyClock } from '../hooks/useStudyClock';
import { computeNextInterval, isCardGone, ReviewRating } from '../utils/srs';
import { fromDevice } from '../offline/fromDevice';
import { askedNow, useCardsLeftBehind, useFilesAway, useOnCopy } from '../offline/cardsAsked';
import { cardsAsRated, rateCard, stillWaiting, unrateCard, useRatingsWait, useRefusedMeanwhile, type GivenRating } from '../offline/ratings';
import { whyRatingStays } from './flashcards/ratingStays';
import {
    ArrowLeft, RotateCcw, Brain,
    BookOpen, ChevronRight, CheckCircle2, Check,
    Loader2, SkipForward, Pencil, Undo2, CircleStop, MoreVertical
} from 'lucide-react';
import { Button, IconButton } from './ui/Button';
import { FOCUS_RING, cx } from './ui/vocabulary';
import { MenuPopover, MenuItem, menuTriggerKeys } from './ui/Popover';
import { LoadFailed, useReloadOnReturn } from './LoadFailed';
import ProgressBar from './ui/ProgressBar';
import { RatingButton } from './flashcards/RatingButton';
import ReportItem, { reportedLine } from './ui/ReportItem';
import { cardRef, flashcardRef, type ItemReport } from '../utils/itemReports';
import { explainRegion } from '../utils/lessonSelection';
import { useTapGuard } from '../hooks/useTapGuard';
import { useItemReports, useReportOn } from '../utils/itemReportStore';
import { useProjectRetention } from '../utils/projectRetention';
import { useTranslation } from 'react-i18next';
import { k } from '../i18n';
import { RATING_ORDER, RATING_STYLES as DIFFICULTY_CONFIG } from './flashcards/ratingStyles';
import SessionAnswers from './flashcards/SessionAnswers';
import { RunPlace } from './flashcards/ComingBack';
import FlashcardView from './FlashcardView';
import PictureRun from './covers/PictureRun';
import { answeredCards, type SessionAnswer } from './flashcards/answeredCards';
import { ContentLang } from '../utils/contentLang';
import { isPhotoPromptCard } from '../utils/photoCard';
import ReadAloudButton from './ui/ReadAloudButton';
import { useConfirmPress } from '../hooks/useConfirmPress';
import { handOverReviews } from '../utils/dueHandOver';
import { ConnectionLine } from './ConnectionLine';
import { KeptNote } from './AnswerNotes';

interface EnrichedFlashcard extends Flashcard {
    node_title?: string;
    categoryTitle?: string;
    categoryId?: number | null;
    // Present only in the cross-project session (GET /api/flashcards/due); project_id also gives the language its text is read in.
    project_id?: number;
    project_name?: string;
    project_color?: string;
}

interface Props {
    /** Omit for a cross-project session over every active project's due cards. */
    projectId?: number;
    /**
     * Where this session's cards come from. Defaults to the due-flashcard
     * endpoints, which is right for a curriculum project's handful of cards on a
     * topic — and wrong for a deck, where "never reviewed" is not "due" and the
     * queue has to be rationed (see server/decks.js). A deck passes its own
     * fetcher rather than this component learning what a deck is.
     */
    fetchCards?: () => Promise<EnrichedFlashcard[]>;
    /** Header label. A stage session says which stage it is. */
    title?: string;
    onClose: () => void;
    onComplete: () => void;
}

/**
 * What a step back has to put back.
 *
 * A rating is given the moment it is pressed, so undo is not a UI state change:
 * it takes that rating back by its name (`offline/ratings.ts`), wherever the
 * rating has got to by then.
 *
 * A skip gave nothing, so its record carries no rating.
 *
 * **These are a STACK, not a map keyed by card.** A map is sound only while a
 * card can be rated at most once per session, and (re)learning steps make a
 * second rating of the same card the normal case: the second entry
 * overwrites the first, so undoing twice restores the state before the second
 * rating and, on the way back past the first, finds nothing to restore and
 * silently moves the cursor over a rating that still stands. One entry per
 * step, popped in step order, is the only
 * shape that matches `history`.
 */
type UndoStep =
    | { kind: 'rate'; index: number; given: GivenRating<EnrichedFlashcard>; refused?: boolean }
    | { kind: 'skip'; index: number }
    /** Moved on from a reported card: nothing was written, so nothing is restored. */
    | { kind: 'pass'; index: number };



/**
 * A review session takes the whole screen.
 *
 * Rendered inside the workspace it would sit under the app header AND the
 * workspace's own tab rail — three stacked bars — which on a phone leaves the
 * card, the only content on the screen, a small share of it. A session is a
 * mode, not a page inside a project — the learner is doing one thing, hundreds
 * of times in a row — so it takes the surface, and closing it puts the
 * dashboard back exactly where it was.
 *
 * `z-[45]` sits above the TaskDock (z-40) and below dialogs (z-50). The dock
 * normally wins that argument so a running generation stays visible, but it is
 * pinned bottom-centre, which is precisely where the four rating buttons are;
 * covering the control pressed hundreds of times a session to show a progress
 * chip is the wrong trade. It reappears the moment the session closes.
 */
const SURFACE = 'fixed inset-0 z-[45] safe-p-0 flex flex-col overflow-hidden page-canvas';

/** The session's own screens (cards waiting, paused, complete) are the whole
 *  screen and are pressed on a phone: their actions stack at full width, lg. */
const SESSION_ACTION = { size: 'lg', block: true } as const;
/** The header's tools, each an icon with its word. */
const SESSION_TOOL = { size: 'sm', variant: 'quiet', className: 'shrink-0' } as const;

/**
 * …and it is rendered at the end of the BODY, never where it was written.
 *
 * `inset: 0` is only half of "the whole screen": the box is still a child of
 * whatever element it was written in, and a MARGIN still applies to it. The
 * deck screen stacks its panels with Tailwind's `space-y-*`, which is a margin
 * on every sibling after the first (`> :not([hidden]) ~ :not([hidden])`) — and
 * a session started from there was written as one of those siblings, so it
 * inherited `margin-top: 24px`: the surface began 24px down the screen and the
 * app header showed above it, sliced in half, for the whole session.
 *
 * The same escape as `Modal`, for one more reason besides: `opacity`,
 * `transform` and `filter` on any ancestor would make that ancestor the
 * containing block, and a surface that claims the screen must not depend on
 * which screen opened it.
 */
function SessionSurface({ className = '', headed = false, label, onBack, children }: { className?: string; headed?: boolean; label: string; onBack: () => void; children: ReactNode }) {
    const { anchor, accent } = usePortalAccent(true);
    // It covers the whole page, so it keeps the keyboard the way a dialog does:
    // focus in, Tab kept inside (it walked out onto the hidden page behind),
    // focus back to the Study button that opened it. A named REGION, not an
    // `aria-modal` dialog: the session keys stand down whenever a modal is
    // open (the card editor over the session), so marking the session itself
    // modal would switch Space and 1-4 off. No Escape: closing is the back
    // arrow, and a session is not something a stray key should end. The
    // phone's own Back is that arrow: without `onBack` it left the page under
    // the session instead of the session.
    // `data-owns-keyboard` keeps the app-wide `c` / `a` from opening a panel
    // UNDER the session and taking focus out of it.
    // The page behind is inert as well: a screen reader's browse mode moves by
    // its own keys, not by Tab, and walked out onto the page and pressed it.
    useInertPage(true);
    const surfaceRef = useRef<HTMLDivElement>(null);
    useDialogFocus(true, surfaceRef, { onBack });
    return (
        <>
            <span ref={anchor} hidden aria-hidden="true" />
            {createPortal((
                <div
                    ref={surfaceRef}
                    tabIndex={-1}
                    role="region"
                    data-owns-keyboard=""
                    aria-label={label}
                    className={`${className ? `${SURFACE} ${className}` : SURFACE} outline-none`}
                    style={accent}
                >
                    {/* The header's colour, up under the phone's clock. */}
                    {headed && <div className="absolute inset-x-0 top-0 safe-pt-0 bg-surface" aria-hidden="true" />}
                    {/* The session covers the header and its line: it says
                        itself that the computer cannot be reached. */}
                    <ConnectionLine />
                    {children}
                </div>
            ), document.body)}
        </>
    );
}

/**
 * The two chips at the top of a card.
 *
 * Two hand-written copies of a 10px uppercase label drift apart quietly
 * (`tracking-widest` against `tracking-wider`), and they sit side by side on
 * the same row, the one place a reader does notice: the difference reads as
 * "these are two different kinds of thing" when they are the same kind of
 * thing, a one-word tag on this card.
 *
 * So the geometry lives in ONE place and only the tone varies. Colour still
 * means something — accent for the flipped state (matching the card's own
 * border), the traffic-light scale for difficulty — but a tone is a fill and a
 * text colour, never a different shape.
 */
type ChipTone = 'neutral' | 'accent' | 'easy' | 'medium' | 'hard';

const CHIP_TONE: Record<ChipTone, string> = {
    neutral: 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300',
    accent: 'bg-accent/20 dark:bg-accent/25 text-accent-fg',
    easy: 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400',
    medium: 'bg-amber-100 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400',
    hard: 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400',
};

function CardChip({ tone, children }: { tone: ChipTone; children: React.ReactNode }) {
    return (
        <span className={`text-2xs font-semibold px-2 py-1 rounded-md ${CHIP_TONE[tone]}`}>
            {children}
        </span>
    );
}

/**
 * "in 4 minutes" — the only place in this app that counts DOWN.
 *
 * Rounded up to whole minutes on purpose: the exact second is not information
 * the learner can act on, and a countdown ticking through 0:03, 0:02 invites
 * them to sit and watch it, which is precisely the behaviour the learn-ahead
 * limit exists to avoid. Intl writes the whole phrase in the interface
 * language ("in 4 Minuten", "4분 후", "через 4 минуты"), so every translation
 * of the sentence places it as a time adverb, never next to its own "in".
 */
function readyIn(at: number, now: number): string {
    return comesBackIn(Math.max(1, Math.ceil((at - now) / 60_000)) / 1440);
}

/** Higher difficulty = harder card (the app's 0-5 display value, derived from
 *  FSRS). Kept beside the chip so the label and the colour cannot disagree. */
const difficultyTone = (d: number): ChipTone => (d >= 3 ? 'hard' : d >= 2 ? 'medium' : 'easy');
const difficultyLabel = (d: number): string => (d >= 3 ? k("Hard") : d >= 2 ? k("Medium") : k("Easy"));

/** A report keeps its card out of the session until the learner's edit settles it. */
const holds = (report: ItemReport | null | undefined) => !!report && report.rewrite?.state !== 'edited';

export default function GlobalFlashcardReview({ projectId, fetchCards, title, onClose, onComplete }: Props) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    // Keycaps are named only when the keys do something (`key_shortcuts`).
    const keyShortcuts = useStore(s => s.keyShortcuts);
    const hasKeyboard = usePhysicalKeyboard() && keyShortcuts;
    // A phone, or any screen used with a finger: one way out, Undo, and the rest
    // in a menu with its words. A mouse on a wider window keeps every tool on
    // the row.
    const phone = usePhoneNav();
    const canHover = useCanHover();
    const compact = phone || !canHover;
    const [moreOpen, setMoreOpen] = useState(false);
    const moreRef = useRef<HTMLButtonElement>(null);
    // A window made wider takes the menu away: its open state goes too, or the
    // review keys would stay off with nothing on screen to close.
    useEffect(() => { if (!compact) setMoreOpen(false); }, [compact]);
    const sessionLabel = title ?? t("Flashcard Review");
    /** Every rating given in this round, by name, and those before it that wait: one that waits to be sent is said to. */
    const [given, setGiven] = useState<string[]>([]);
    const waits = useRatingsWait(given);

    const [cards, setCards] = useState<EnrichedFlashcard[]>([]);
    const [loading, setLoading] = useState(true);
    /** The due cards could not be fetched: said as such, never as an empty deck. */
    const [loadError, setLoadError] = useState<unknown>(null);
    const [skipped, setSkipped] = useState(0);
    /** The cards deleted on the way, by their place in the queue. */
    const [removed, setRemoved] = useState<number[]>([]);
    /** Cards left the run with the computer. */
    const [leftSome, setLeftSome] = useState(false);
    /** Reported cards moved past, and cards reviewed elsewhere meanwhile: out of the session, but not reviewed in it. */
    const [passed, setPassed] = useState<number[]>([]);
    /** Cards the server refused a rating of, once it was reached: not reviewed, unless another answer of theirs counts. */
    const [refused, setRefused] = useState<number[]>([]);
    /** Cards reported while they were on screen: not counted while the report holds. */
    const [flagged, setFlagged] = useState<number[]>([]);
    const reports = useItemReports(s => s.byRef);
    /** The cards are those of a downloaded course. */
    const [fromCopy, setFromCopy] = useState(false);
    const [editing, setEditing] = useState(false);
    const [endedEarly, setEndedEarly] = useState(false);
    /**
     * Every rating given that counts, in order, by the name it was given under:
     * an undo takes its own out, and so does the server that will not have one.
     * Kept apart from the undo steps, which hold skipped cards too. The finish
     * screen's counts and its list of cards are both read from it.
     */
    const [answers, setAnswers] = useState<SessionAnswer[]>([]);
    const uncount = useCallback((name: string) => setAnswers(prev => prev.filter(a => a.id !== name)), []);
    /** The cards of one answer are listed over the finish screen. */
    const [listing, setListing] = useState(false);
    /** The cards answered Again, once more after the end: a run of its own that keeps their dates. */
    const [missedRun, setMissedRun] = useState<EnrichedFlashcard[] | null>(null);

    const queue = useReviewQueue(cards.length);
    // One entry per step taken, newest last — the same shape as the queue's own
    // history, so the two cannot drift. The index it carries stays meaningful
    // because `cards` is never spliced (see `dropCard`).
    const undoSteps = useRef<UndoStep[]>([]);
    const [undoing, setUndoing] = useState(false);
    /**
     * A rating or an undo is on its way to the server. A REF, not state: two key
     * presses inside one frame both run before a re-render, and each would send
     * its own rating of the same card.
     */
    const writing = useRef(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        loadDueCards();
        // `fetchCards` is a closure the caller rebuilds each render, so it is
        // deliberately not a dependency — a session must not reload itself out
        // from under the learner because its parent re-rendered.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectId]);

    // The phone's reminder counts from what this session leaves due.
    useEffect(() => handOverReviews, []);

    /** What a downloaded course's session heard is still due, once the computer was back (`askAgain`). */
    const [stillDue, setStillDue] = useState<ReadonlySet<number> | null>(null);
    /** The due cards, without those rated here whose rating is still on its way. */
    const readDue = () => cardsAsRated((): Promise<EnrichedFlashcard[]> => fetchCards
        ? fetchCards()
        : projectId != null
            ? api.getDueFlashcards(projectId)
            : api.getAllDueFlashcards(), { due: true });
    /** Each load of the session. The newest decides; an answer to an older one is dropped, or it would put other cards under the queue's places. */
    const loads = useRef(0);
    const loadDueCards = async () => {
        const load = ++loads.current;
        setStillDue(null);
        setLoading(true);
        setLoadError(null);
        try {
            const due = await readDue();
            if (load !== loads.current) return;
            setCards(due);
            setFromCopy(fromDevice(due));
        } catch (e: any) {
            // On screen, with a way to try again. A toast alone left `cards`
            // empty, and an empty session reads as "No cards due".
            if (load === loads.current) setLoadError(e ?? new Error(''));
        } finally {
            if (load === loads.current) setLoading(false);
        }
    };
    /**
     * A downloaded course does not know what was reviewed elsewhere since. Once
     * the computer is back it is asked, and the cards still to come that it no
     * longer lists leave the session: rated again, they would be reviewed twice.
     */
    const askAgain = async () => {
        const load = loads.current;
        const due = await readDue();
        if (load !== loads.current) return;
        setFromCopy(fromDevice(due));
        setStillDue(new Set(due.map(c => c.id)));
    };
    const leaveOut = (out: Iterable<number>) => {
        const gone = new Set(out);
        // Not a step back to one of them either: only a skip leaves such a step.
        const left = undoSteps.current.filter(s => !gone.has(s.index));
        const skips = undoSteps.current.length - left.length;
        undoSteps.current = left;
        setSkipped(n => n - skips);
        setPassed(prev => [...prev, ...gone]);
    };
    const filesAway = useFilesAway(), onCopy = useOnCopy();
    useCardsLeftBehind(queue, cards, loading || saving || undoing || editing || moreOpen || listing, left => { leaveOut(left); setLeftSome(true); });
    useEffect(() => {
        if (!stillDue || saving || undoing) return;
        setStillDue(null);
        leaveOut(queue.dropUnseen(i => !stillDue.has(cards[i].id)));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `leaveOut` is made of the same
    }, [stillDue, saving, undoing, queue, cards]);
    // With no card on screen there is none to keep: the computer may have some.
    useReloadOnReturn(loadError !== null || fromCopy, () => (loadError !== null || cards.length === 0 ? loadDueCards() : askAgain().catch(() => { /* gone again: asked at the next return */ })), loading);

    const reviewAgain = () => {
        undoSteps.current = [];
        dropped.current.clear();
        setGiven(stillWaiting);
        queue.reset();
        setSkipped(0);
        setRemoved([]);
        setLeftSome(false);
        setPassed([]);
        setRefused([]);
        setFlagged([]);
        setEndedEarly(false);
        setAnswers([]);
        void loadDueCards();
    };
    // Every card left with the computer, and none was answered: it is back, and so are they.
    useReloadOnReturn(leftSome && queue.isComplete && answers.length === 0, reviewAgain, loading);

    const currentCard = cards[queue.index];
    // A load error may have no message (''), so it is tested against null.
    const sessionComplete = !loading && loadError === null && (cards.length === 0 || queue.isComplete || endedEarly);
    /**
     * Every card has been answered and the only ones left are further out than
     * the learn-ahead window. This is neither "finished" nor a stuck screen, and
     * showing either of those would be a lie — so it gets its own state, with
     * the two things the learner can actually do about it.
     *
     * With the default 1m/10m ladder against a 20-minute window this is
     * unreachable; it is what a longer ladder degrades into. See
     * `LEARN_AHEAD_MS` in useReviewQueue.
     */
    const waiting = !loading && loadError === null && !sessionComplete && queue.waitingUntil !== null;
    /**
     * A card is on screen to flip, rate or undo. The Paused, Complete, waiting
     * and error screens still hold `cards[queue.index]` (End session leaves the
     * queue where it was), so the keys and the rating check this rather than
     * whether a card exists.
     */
    const cardOnScreen = !!currentCard && !loading && loadError === null && !sessionComplete && !waiting;
    /** Finished, not paused: the last rating can still be taken back. */
    const undoFromComplete = sessionComplete && queue.isComplete && queue.canGoBack;
    // Each card on its own course's target: a mixed session holds several.
    const retention = useProjectRetention(currentCard?.project_id ?? projectId);
    const cardMedia = parseCardMedia(currentCard?.media);
    // A photo card asks which topic it shows: the topic chips wait for the turn.
    const placeHidden = !queue.flipped && !currentCard?.covers && isPhotoPromptCard(currentCard?.front, cardMedia);
    // A card reported as wrong is out of the session: a model-written one is
    // gone, the learner's own is set aside until they edit it. It is not rated
    // (a rating would schedule it again); the footer offers Next instead. Once
    // their own card is edited the report is settled and it is rated as usual.
    const currentRef = flashcardRef(currentCard);
    const currentReport = useReportOn(currentRef);
    const reportHolds = holds(currentReport);
    // Undo can step back from a reported card, and the session end there: it was
    // never moved past, and is no more a reviewed card for that.
    useEffect(() => {
        if (reportHolds && cardOnScreen) setFlagged(prev => (prev.includes(queue.index) ? prev : [...prev, queue.index]));
    }, [reportHolds, cardOnScreen, queue.index]);
    // Once that report is undone or settled the card is like any other: reported
    // again from the finish screen's list, it keeps its row there, with its Undo.
    useEffect(() => {
        setFlagged(prev => (prev.every(i => holds(reports[flashcardRef(cards[i]) ?? ''])) ? prev : prev.filter(i => holds(reports[flashcardRef(cards[i]) ?? '']))));
    }, [reports, cards]);

    // Focus follows the session for a keyboard: the flip takes away the Reveal
    // button that held it, so it moves to the ratings; a rating brings the next
    // card's Reveal button. Only from where the session left it (the ratings,
    // nowhere, or the session surface, which takes focus as it opens),
    // never out of a control the learner moved to.
    const revealRef = useRef<HTMLButtonElement>(null);
    const cardTextRef = useRef<HTMLDivElement>(null);
    // A tap turns the card; a drag that selects its words for Explain does not
    // (`useTapGuard`), nor a press that only lets such a selection go.
    const { setFlipped } = queue;
    const plateTap = useTapGuard(useCallback(() => setFlipped(f => !f), [setFlipped]), false, true);
    const readAloud = useStore(s => s.a11y.readAloud);
    // The chip row leaves the corner group its room. The group's width moves
    // with the language (a reported item's "Reported" and Undo) and
    // with read aloud, so the room is measured: a fixed padding let a Dutch
    // difficulty chip run under the read-aloud button at 360px. A callback
    // ref, because the card mounts after the loading screen.
    const [corner, setCorner] = useState<HTMLDivElement | null>(null);
    const [cornerWidth, setCornerWidth] = useState(0);
    useLayoutEffect(() => {
        if (!corner) { setCornerWidth(0); return; }
        const measure = () => setCornerWidth(corner.offsetWidth);
        measure();
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
        ro?.observe(corner);
        return () => ro?.disconnect();
    }, [corner]);
    const ratingsRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const active = document.activeElement;
        const lost = focusIsLost(active);
        if (queue.flipped) { if (lost) ratingsRef.current?.focus(); }
        else if (lost || ratingsRef.current?.contains(active)) revealRef.current?.focus();
    }, [queue.flipped, currentCard?.id]);

    // Closed, the editor gives focus back to Edit, where Space would open it again: the session goes on
    // from its own control. More, on a phone, keeps it.
    const wasEditing = useRef(false);
    useEffect(() => {
        if (wasEditing.current && !editing && !compact) (queue.flipped ? ratingsRef : revealRef).current?.focus();
        wasEditing.current = editing;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only as the editor closes
    }, [editing]);

    // A deleted card is treated as reviewed rather than spliced out of `cards`:
    // the queue tracks its position by INDEX, so removing an element mid-session
    // would silently renumber every card it has already seen.
    // Its own undo steps go with it: a step back to it would offer to restore a
    // row that isn't there. The other cards' steps stay. Once per card: one
    // rated twice while the computer was away is refused twice.
    const dropped = useRef(new Set<number>());
    const dropCard = useCallback((...places: number[]) => {
        const gone = places.filter(i => cards[i] && !dropped.current.has(cards[i].id));
        if (!gone.length) return;
        for (const i of gone) dropped.current.add(cards[i].id);
        setRemoved(prev => [...prev, ...gone]);
        setPassed(prev => prev.filter(i => !gone.includes(i)));
        undoSteps.current = undoSteps.current.filter(s => !gone.includes(s.index));
        queue.drop(...gone);
    }, [queue, cards]);
    useRefusedMeanwhile(loading || loadError !== null || saving || undoing || editing || moreOpen || listing, ({ cardId, name, gone }) => {
        // That answer counts nowhere.
        uncount(name);
        const index = cards.findIndex(c => c.id === cardId);
        setRefused(prev => [...prev.filter(i => i !== index), index]);
        // A reported card is gone with its report, and leaves by its own button.
        if (gone && !holds(useItemReports.getState().byRef[flashcardRef(cards[index]) ?? ''])) dropCard(index);
    });
    const handleDeleted = useCallback(() => dropCard(queue.index), [queue, dropCard]);

    const handleRate = useCallback(async (rating: ReviewRating) => {
        if (!cardOnScreen || !currentCard || writing.current || reportHolds) return;
        writing.current = true;
        setSaving(true);
        try {
            const rated = await rateCard(currentCard, rating, retention);
            // Keep the card here as the rating left it, or a second rating of
            // the same card in one session would be computed from stale state.
            // This is load-bearing: a card on a (re)learning ladder IS rated
            // more than once per session.
            setCards(prev => prev.map(c => (c.id === currentCard.id ? { ...c, ...rated.card } : c)));
            setGiven(prev => [...prev, rated.given.name]);
            undoSteps.current.push({ kind: 'rate', index: queue.index, given: rated.given });
            setAnswers(prev => [...prev, { id: rated.given.name, index: queue.index, rating }]);
            // A rating that leaves the card on a (re)learning step schedules it
            // minutes out, not days: it stays in the session and comes round
            // again. `backAt` goes by FSRS's state rather than by the interval,
            // because a relearning card can be scheduled a day out and still
            // belong on the ladder.
            queue.advance(rated.backAt);
        } catch (e: any) {
            // Deleted in another window or on another device since the session
            // opened: rating it again can never work, so the session goes on.
            if (isCardGone(e)) {
                handleDeleted();
                addToast('info', t("Flashcard deleted"));
                return;
            }
            addToast('error', t("Your rating wasn't saved. Rate the card again."), e.message);
        } finally {
            writing.current = false;
            setSaving(false);
        }
    }, [cardOnScreen, currentCard, queue, addToast, reportHolds, retention, handleDeleted]);

    /**
     * Take back the last rating — the one control that makes a mis-tap
     * reversible. The rating may be on the server already, so its undo is sent,
     * or kept to be sent, before the queue steps: undo that only moved the
     * cursor would leave the card scheduled by a rating the learner has just
     * been told was undone.
     */
    const handleUndo = useCallback(async () => {
        if (writing.current || !queue.canGoBack) return;
        const step = undoSteps.current[undoSteps.current.length - 1];
        if (!step) return;
        const card = cards[step.index];
        writing.current = true;
        setUndoing(true);
        try {
            if (step.kind === 'rate' && card) {
                const restored = await unrateCard(step.given);
                setCards(prev => prev.map(c => (c.id === card.id ? { ...c, ...restored } : c)));
                uncount(step.given.name);
            } else if (step.kind === 'skip') {
                setSkipped(n => Math.max(0, n - 1));
            } else if (step.kind === 'pass') {
                setPassed(prev => prev.filter(i => i !== step.index));
            }
            undoSteps.current.pop();
            queue.back();
            // End session on a reported last card finishes the queue: undone there, it
            // goes on. Pressed while an undo from a card is saving, it stays ended.
            if (undoFromComplete) setEndedEarly(false);
        } catch (e: any) {
            const stays = whyRatingStays(e);
            if (isCardGone(e)) {
                // Deleted since it was rated, in another tab or on another
                // device: nothing to give back, so the card leaves the run.
                dropCard(step.index);
                addToast('info', t("Flashcard deleted"), stays ? t(stays) : undefined);
                return;
            }
            // Reported since: once the report is undone it can be taken back, so
            // the step stays. Refused twice, it makes way for the one under it.
            if (e?.data?.conflict === 'reported' && step.kind === 'rate' && !step.refused) {
                step.refused = true;
                addToast('error', t("Couldn't undo that"), e.message);
                return;
            }
            // The server will not take this one back, so the step leaves the
            // undo stack: the one before it still undoes. The advice to undo
            // the report goes with it.
            undoSteps.current.pop();
            queue.forgetLast();
            addToast('error', t("Couldn't undo that"), stays ? t(stays) : e?.data?.conflict === 'reported' ? undefined : e.message);
        } finally {
            writing.current = false;
            setUndoing(false);
        }
    }, [queue, cards, addToast, dropCard, uncount, undoFromComplete]);

    // Not while a rating or an undo is on its way: the card under the menu or
    // the editor would change as it lands, or the screen would end with the
    // review keys still off.
    const openMore = () => { if (!writing.current) setMoreOpen(true); };
    const openEditor = () => { if (!writing.current) setEditing(true); };

    const handleSkip = () => {
        // A skip during a save would land its step BEFORE the rating's.
        if (writing.current) return;
        // A reported card is left for good, whichever button leaves it.
        if (reportHolds) return handlePass();
        // With nowhere to go (the last card left) nothing was skipped: an undo
        // step for it would take back the rating before it instead.
        const from = queue.index;
        if (!queue.skip()) return;
        undoSteps.current.push({ kind: 'skip', index: from });
        setSkipped(s => s + 1);
    };

    /** On from a reported card, for good: it does not come round again. */
    const handlePass = () => {
        if (writing.current) return;
        undoSteps.current.push({ kind: 'pass', index: queue.index });
        setPassed(prev => [...prev, queue.index]);
        queue.advance();
    };

    const handleEnd = () => {
        if (reportHolds) handlePass();
        setEndedEarly(true);
    };

    const handleSaved = useCallback((saved: Flashcard) => {
        setCards(prev => prev.map(c => (c.id === saved.id ? { ...c, ...saved } : c)));
        // Editing a card reported as wrong settles the report on the server;
        // ask, so the ratings come back without a reload.
        const ref = cardRef(saved.id);
        if (ref && useItemReports.getState().byRef[ref]) void useItemReports.getState().refresh([ref]);
    }, []);

    const confirmRate = useConfirmPress<ReviewRating>(`${currentCard?.id}:${queue.flipped}`);
    useFlashcardKeys({
        // The editor owns the keyboard while it is open, or typing a card's
        // answer would flip the card under the dialog and rate it "1". With no
        // card on screen (Paused, Complete, waiting, an error), Space and 1-4
        // would act on the hidden card End session left the queue on. Undo
        // alone stays on the Complete screen of a session that ran out: it is
        // the only way back from a mis-tap on the last card.
        // The More menu's rows own the keys while it is open.
        enabled: !editing && !moreOpen && (cardOnScreen || undoFromComplete),
        flipped: queue.flipped,
        onFlip: () => { if (cardOnScreen) queue.setFlipped(f => !f); },
        onRate: cardOnScreen ? (i) => confirmRate.press(RATING_ORDER[i], () => handleRate(RATING_ORDER[i])) : undefined,
        onUndo: handleUndo,
    });

    // The session is a screen of its own over whatever opened it: it owns the
    // study clock while it is up, card by card, and its summary (or the wait
    // for a card on the ladder) is on screen but studies nothing.
    useStudyClock(
        cardOnScreen && currentCard ? { nodeId: currentCard.node_id, activity: 'cards' } : null,
        { layer: 'session' },
    );

    if (loading) {
        return (
            <SessionSurface label={sessionLabel} onBack={onClose}>
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center">
                        <Loader2 className="w-10 h-10 text-accent-fg animate-spin mx-auto mb-4" />
                        <p className="text-secondary font-medium">{t("Loading due flashcards…")}</p>
                    </div>
                </div>
            </SessionSurface>
        );
    }

    if (loadError !== null) {
        return (
            <SessionSurface label={sessionLabel} onBack={onClose} className="items-center justify-center safe-p-8">
                <LoadFailed title={t("Couldn't load your cards")} waiting={t("Waiting for your cards")} error={loadError} onRetry={loadDueCards} onClose={onClose} />
            </SessionSurface>
        );
    }

    if (waiting) {
        return (
            <SessionSurface label={sessionLabel} onBack={onClose} className="items-center safe-p-8 overflow-y-auto">
                <div className="my-auto max-w-sm w-full text-center flex flex-col gap-5">
                    <div className="[@media(max-height:30rem)]:hidden w-20 h-20 mx-auto rounded-full flex items-center justify-center bg-slate-100 dark:bg-slate-700">
                        <RotateCcw className="w-10 h-10 text-slate-400" aria-hidden="true" />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-slate-900 dark:text-white">{t("Nothing to show just yet")}</h2>
                        <p className="mt-2 text-secondary">
                            {/* One sentence, one key: a count phrase plus
                                loose fragments ("still being learned and", a
                                bare "comes" or "come", the tail) cannot be
                                assembled by any language whose verb agreement
                                or word order differs from English's. */}
                            {t("{{count}} cards are still being learned and come back {{readyIn}}.", {
                                count: queue.pendingCount,
                                readyIn: readyIn(queue.waitingUntil as number, Date.now()),
                            })}
                        </p>
                    </div>
                    <div className="flex flex-col gap-2">
                        {/* Answering early is not free — the card is still well
                            remembered, so FSRS earns it a shorter interval than
                            waiting would have. That is the learner's call, and
                            the button says which way it goes rather than hiding
                            the trade behind "Continue". */}
                        <Button {...SESSION_ACTION} variant="primary" onClick={queue.serveNow}>
                            {t("Show them now anyway", { count: queue.pendingCount })}
                        </Button>
                        <Button {...SESSION_ACTION} onClick={() => setEndedEarly(true)}>
                            {t("End session")}
                        </Button>
                    </div>
                </div>
            </SessionSurface>
        );
    }

    if (sessionComplete) {
        const totalReviewed = answers.length;
        const reportedAt = (i: number) => holds(reports[flashcardRef(cards[i]) ?? '']);
        const reported = flagged.filter(reportedAt);
        const answered = answeredCards(answers, [...removed, ...passed, ...reported]);
        const missed = answered.filter(c => c.ratings.includes('again')).map(c => cards[c.index]).filter(askedNow);
        // Three states reached this screen and only two messages existed, so
        // ending a session early with nothing reviewed announced "No cards due
        // - all flashcards are up to date", which is the one thing that is
        // certainly false: the cards are still due, the learner just left. It
        // also offered no way back in, because the resume button was gated on
        // having reviewed something - so a mis-tapped End session read as an
        // empty deck and stranded you on Done.
        // A reported card is not due, wherever it was reported.
        const remaining = cards.filter((_, i) => !queue.isReviewed(i) && !reportedAt(i)).length;
        const stoppedShort = cards.length > 0 && endedEarly && !queue.isComplete && remaining > 0;
        // Cards finished, not buttons pressed. With a (re)learning ladder one
        // card can take three or four answers, and "you reviewed 92 flashcards"
        // out of a deck of 88 is a number that cannot be true. A card deleted
        // or reported on the way was not reviewed, nor one whose rating the
        // server refused. One whole sentence and no more: fragments glued after
        // it ("(9 answers), skipped 1") fit no other language, and the answers
        // are counted in the tiles below.
        const unrated = refused.filter(i => queue.isReviewed(i) && !answers.some(a => a.index === i) && !removed.includes(i) && !passed.includes(i));
        const finished = Math.max(0, queue.reviewedCount - removed.length - passed.length - unrated.length);
        const reviewedLine = finished > 0 ? t("You reviewed {{count}} flashcards", { count: finished }) : null;
        // Nothing came, or everything that came was deleted or reported unanswered.
        const nothingDue = cards.length === 0 || (!stoppedShort && finished === 0 && totalReviewed === 0);
        return (
            <SessionSurface label={sessionLabel} onBack={onClose} className="items-center safe-p-8 overflow-y-auto">
                {/* Centred by its margins: on a phone on its side this is taller than the
                    screen, and `justify-center` puts its top out of reach of the scroll. */}
                <div className="my-auto max-w-md w-full text-center flex flex-col gap-6">
                    <div className={`[@media(max-height:30rem)]:hidden w-24 h-24 mx-auto rounded-full flex items-center justify-center ${totalReviewed > 0 && !stoppedShort ? 'bg-emerald-100 dark:bg-emerald-900/30' : 'bg-slate-100 dark:bg-slate-700'}`}>
                        {stoppedShort ? (
                            <CircleStop className="w-12 h-12 text-slate-400" />
                        ) : totalReviewed > 0 ? (
                            <CheckCircle2 className="w-12 h-12 text-emerald-500" />
                        ) : (
                            <BookOpen className="w-12 h-12 text-slate-400" />
                        )}
                    </div>

                    <div>
                        <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
                            {nothingDue ? (filesAway ? t("No more cards here for now") : t("No cards due")) : stoppedShort ? t("Session paused") : t("Session complete")}
                        </h2>
                        {(nothingDue || reviewedLine) && (
                            <p className="text-muted mt-2">
                                {nothingDue ? (filesAway ? t("Cards that ask with a picture or a sound wait for your computer.") : t("All flashcards are up to date. Check back later!")) : reviewedLine}
                            </p>
                        )}
                        {/* Its own line: two counts are two sentences. */}
                        {stoppedShort && (
                            <p className="text-muted mt-1">{t("{{count}} cards still due", { count: remaining })}</p>
                        )}
                        {leftSome && onCopy && !nothingDue && <p className="text-muted mt-1">{t("Cards that ask with a picture or a sound wait for your computer.")}</p>}
                        {waits && <KeptNote saved={waits === 'saved'} many={waits !== 'undo'} centred className="mt-3" />}
                    </div>

                    <SessionAnswers answered={answered} cardAt={i => cards[i]} onListing={setListing} projectId={projectId} held={() => writing.current} />

                    {/* A mis-tap on the last card: with keys, Z takes it back
                        from here; without them this is the only way. It sits with
                        the answers it changes, apart from the ways out below. */}
                    {undoFromComplete && !hasKeyboard && (
                        <div className="-mt-2 flex justify-center">
                            <Button
                                size="lg"
                                wrap
                                onClick={() => void handleUndo()}
                                busy={undoing}
                                icon={<Undo2 className="w-4 h-4 shrink-0" aria-hidden="true" />}
                            >
                                {undoSteps.current[undoSteps.current.length - 1]?.kind === 'rate' ? t("Change the last answer") : t("Undo")}
                            </Button>
                        </div>
                    )}

                    <div className="flex flex-col gap-2 w-full max-w-xs mx-auto">
                        {/* Resuming is not "Review again": the queue still holds
                            its position and its history, so going back in must
                            not reload and restart at card 1. */}
                        {stoppedShort && (
                            <Button {...SESSION_ACTION} variant="primary" onClick={() => setEndedEarly(false)}>
                                {t("Resume session")}
                            </Button>
                        )}
                        {/* The way on from a finished run is out: another round
                            holds only what has come due since. */}
                        <Button {...SESSION_ACTION} variant={stoppedShort ? undefined : 'primary'} onClick={onComplete}>
                            {t("Done")}
                        </Button>
                        {!stoppedShort && missed.length > 0 && (
                            <Button {...SESSION_ACTION} disabled={undoing} onClick={() => setMissedRun(missed)}>
                                {t("Practise the {{count}} you missed", { count: missed.length })}
                            </Button>
                        )}
                        {!stoppedShort && totalReviewed > 0 && missed.length === 0 && (
                            <Button
                                {...SESSION_ACTION}
                                // An undo landing in the new round would open it on the old card.
                                disabled={undoing}
                                onClick={reviewAgain}
                            >
                                {t("Review again")}
                            </Button>
                        )}
                    </div>
                </div>
                {missedRun && (
                    <PictureRun onClose={() => setMissedRun(null)}>
                        {/* A second run starts from what this one left, or its ratings would undo these. */}
                        <FlashcardView flashcards={missedRun} onClose={() => setMissedRun(null)}
                            onSeen={seen => setCards(prev => prev.map(c => (seen[c.id] ? { ...c, ...seen[c.id] } : c)))}
                            onDelete={id => dropCard(cards.findIndex(c => c.id === id))} />
                    </PictureRun>
                )}
            </SessionSurface>
        );
    }

    if (!currentCard) return null;

    const progressPercent = cards.length > 0 ? (queue.progress / cards.length) * 100 : 0;

    return (
        <SessionSurface label={sessionLabel} onBack={onClose} headed>
            {/* Header. ONE row, not a title over a subtitle: the second line
                cost 16px of a screen whose scarcest resource is vertical space,
                to repeat a word ("Flashcard Review") that the four rating
                buttons at the bottom already make obvious. The count is the
                part worth keeping, so it moves up onto the row. */}
            <div data-review-header className="flex items-center gap-2 px-2 py-1.5 sm:px-6 sm:py-3 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 shrink-0">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                    <IconButton size="sm" onClick={onClose} label={t("Close review")} icon={<ArrowLeft className="w-5 h-5" />} />
                    <Brain className="hidden sm:block w-5 h-5 text-accent-fg shrink-0" aria-hidden="true" />
                    <h2 className="font-semibold text-slate-900 dark:text-white hidden sm:inline shrink-0 truncate">
                        {title ?? t("Flashcard Review")}
                    </h2>
                    <RunPlace queue={queue} short>
                        <p className="text-sm text-muted tabular-nums truncate">
                            <span dir="ltr" className="sm:hidden">{queue.place} / {cards.length}</span>
                            <span className="hidden sm:inline">
                                {t("{{min}} of {{length}} cards", { count: cards.length, min: queue.place, length: cards.length })}
                                {skipped > 0 && <>{' '}{t("• {{skipped}} skipped", { count: skipped, skipped })}</>}
                                {removed.length > 0 && <>{' '}{t("• {{removed}} deleted", { count: removed.length, removed: removed.length })}</>}
                            </span>
                        </p>
                    </RunPlace>
                </div>
                <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                    <div className={`text-xs text-muted ${hasKeyboard ? 'block' : 'hidden'}`}>
                        <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded text-3xs">Space</kbd> {t("flip")}
                        <span className="mx-1">•</span>
                        <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded text-3xs">1-4</kbd> {t("rate")}
                        <span className="mx-1">•</span>
                        <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded text-3xs">Z</kbd> {t("undo")}
                    </div>
                    {/* Undo. Rendered only when there IS a step back — a control
                        that is permanently there and permanently disabled is
                        furniture. It sits before Edit because it is the one
                        pressed in a hurry, right after the mis-tap. */}
                    {queue.canGoBack && (
                        <Button
                            {...SESSION_TOOL}
                            onClick={() => void handleUndo()}
                            busy={undoing}
                            aria-label={t("Undo the last rating")}
                            title={t("Go back to the previous card and take back its rating")}
                            icon={<Undo2 className="w-4 h-4" aria-hidden="true" />}
                        >
                            {t("Undo")}
                        </Button>
                    )}
                    {compact ? (
                        <>
                            <IconButton
                                ref={moreRef}
                                size="sm"
                                label={t("More")}
                                tooltip={false}
                                icon={<MoreVertical className="w-5 h-5" />}
                                aria-haspopup="menu"
                                aria-expanded={moreOpen}
                                onClick={() => (moreOpen ? setMoreOpen(false) : openMore())}
                                onKeyDown={menuTriggerKeys(openMore)}
                            />
                            <MenuPopover open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} label={t("More")} align="end">
                                <MenuItem icon={<Pencil className="w-4 h-4" />} onSelect={() => {
                                    // The editor hands focus back to whatever held it, and this row is about to go.
                                    moreRef.current?.focus();
                                    setMoreOpen(false);
                                    openEditor();
                                }}>
                                    {t("Edit or delete this card")}
                                </MenuItem>
                                <MenuItem icon={<SkipForward className="w-4 h-4" />} onSelect={() => { setMoreOpen(false); handleSkip(); }}>
                                    {t("Skip this card")}
                                </MenuItem>
                            </MenuPopover>
                        </>
                    ) : (
                        <>
                            {/* Fixing a card where you met it. A bad card is only ever
                                noticed mid-review, and "remember to fix it later" means
                                never. */}
                            <Button
                                {...SESSION_TOOL}
                                onClick={openEditor}
                                title={t("Edit or delete this card")}
                                aria-label={t("Edit or delete this card")}
                                icon={<Pencil className="w-4 h-4" aria-hidden="true" />}
                            >
                                {t("Edit")}
                            </Button>
                            <Button
                                {...SESSION_TOOL}
                                onClick={handleSkip}
                                title={t("Skip this card")}
                                aria-label={t("Skip this card")}
                                icon={<SkipForward className="w-4 h-4" aria-hidden="true" />}
                            >
                                {t("Skip")}
                            </Button>
                            <Button
                                {...SESSION_TOOL}
                                onClick={handleEnd}
                                // No aria-label: it would read "End this review session"
                                // over a visible "End session" that a voice user says.
                                title={t("End this review session")}
                                icon={<CircleStop className="w-4 h-4" aria-hidden="true" />}
                            >
                                {t("End session")}
                            </Button>
                        </>
                    )}
                </div>
            </div>

            {/* Progress bar */}
            <ProgressBar value={progressPercent} size="sm" flush decorative className="shrink-0" />

            {/* Card area. The CARD is the scroll region, and that is the whole
                fix: the frame around it (header, rating footer) never moves, so
                the four buttons stay under the thumb, while a card with three
                supporting lines, a picture and two clips scrolls INSIDE its own
                plate instead of overflowing it. Before, nothing scrolled and
                nothing was clipped either — the content simply overlapped
                itself and ran off the bottom of the card (see CardFace).

                There is deliberately no second scroller wrapping this one: a
                scroll region inside a scroll region on a phone means the
                browser guessing which one a drag meant, and it guesses wrong
                near the boundary. */}
            {/* A phone on its side: the answer has to fit under its question, so the
                line naming the course and the wide margins give way. */}
            <div className="flex-1 min-h-0 flex justify-center p-2 sm:p-6 [@media(max-height:30rem)]:sm:p-2">
                {/* A picture asked about gets the wider plate: its words stand beside it there. */}
                <div className={`w-full ${currentCard.covers ? 'max-w-5xl' : 'max-w-2xl'} min-h-0 flex flex-col`}>
                    {/* Category context */}
                    {((!placeHidden && currentCard.categoryTitle) || currentCard.project_name) && (
                        <div className={`items-center justify-center gap-1.5 mb-3 flex-wrap [@media(max-height:30rem)]:hidden ${projectId != null ? 'hidden sm:flex' : 'flex'}`}>
                            <span className="text-xs text-muted">{t("From:")}</span>
                            {currentCard.project_name && (
                                <>
                                    <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-700 px-2 py-0.5 rounded-full">
                                        <span
                                            className="w-2 h-2 rounded-full shrink-0"
                                            style={{ backgroundColor: currentCard.project_color || '#64748B' }}
                                            aria-hidden="true"
                                        />
                                        {currentCard.project_name}
                                    </span>
                                    {!placeHidden && currentCard.categoryTitle && <ChevronRight className="w-3 h-3 text-slate-300 dark:text-slate-600" />}
                                </>
                            )}
                            {!placeHidden && currentCard.categoryTitle && (
                                <span className="text-xs font-medium text-accent-fg bg-accent/10 px-2 py-0.5 rounded-full">
                                    {currentCard.categoryTitle}
                                </span>
                            )}
                            {!placeHidden && currentCard.node_title && currentCard.node_title !== currentCard.categoryTitle && (
                                <>
                                    <ChevronRight className="w-3 h-3 text-slate-300 dark:text-slate-600" />
                                    <span className="text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-700 px-2 py-0.5 rounded-full">
                                        {currentCard.node_title}
                                    </span>
                                </>
                            )}
                        </div>
                    )}

                    {/* The card */}
                    {/* The card is one surface in the THEME's colour on both
                        sides. Accent belongs to the things that are accents —
                        the ANSWER chip, the answer line, a playing clip — not
                        to the whole plate behind them: tinting the block makes
                        every picture on it look like it is sitting in a
                        coloured box, and turns "flipped" into a change of
                        wallpaper rather than a change of content.

                        `focus-visible` only, and no ring on a mouse click: the
                        card is a div with a tabindex, so clicking it drew a
                        hard focus box around the whole thing. Keyboard users
                        still get a visible ring. */}
                    {/* The plate is CONTENT, not a button: a screen reader reads a
                        button's children as one name, so wrapping the card in a
                        "Flip flashcard" button hid the card's own words. A click
                        on it still flips, for the pointer; the keyboard and a
                        screen reader flip with the footer's Reveal answer
                        button or Space. The flag sits over its top-right corner
                        as a sibling, and the chip row leaves it the room. */}
                    <div className="relative flex-1 min-h-0 flex flex-col">
                    <div ref={setCorner} className="absolute end-1.5 top-1 z-10 flex items-center gap-1 sm:end-3 sm:top-2.5">
                        <ReadAloudButton key={`${currentCard.id}-${queue.flipped}`} target={cardTextRef} size="md" />
                        <ReportItem key={currentCard.id} itemRef={currentRef} surface="review" hideKey={!queue.flipped} />
                    </div>
                    {/* Its words can be selected for Explain: a press that
                        selects, or that lets a selection on it go, does not
                        turn the card. */}
                    <div
                        ref={cardTextRef}
                        data-review-card
                        onPointerDown={plateTap.onPointerDown}
                        onClick={plateTap.onClick}
                        className="cursor-pointer flex-1 min-h-0 flex flex-col rounded-2xl"
                    >
                        <div className={`flex flex-1 min-h-0 flex-col rounded-2xl border-2 transition-colors duration-300 bg-white dark:bg-slate-800 shadow-lg shadow-slate-200/50 dark:shadow-slate-900/30 ${queue.flipped
                            ? 'border-accent/40'
                            : 'border-slate-200 dark:border-slate-600'
                            }`}>
                            {/* The two chips are a real row, not absolute
                                overlays. Pinned to the plate they would have
                                sat ON the card's first line the moment the
                                content scrolled under them, and they were
                                costing 48px of top padding to clear. */}
                            {/* Both chips sit at the start: the corner group over the
                                end grows by read aloud and a report's Undo,
                                which would cover a chip there. The end padding is the
                                group's measured width plus air, and the chips
                                wrap when even that leaves them too little. */}
                            <div
                                data-read-skip
                                style={cornerWidth ? { paddingInlineEnd: `calc(${cornerWidth}px + 1.25rem)` } : undefined}
                                className={`flex shrink-0 flex-wrap items-center gap-2 ps-3 pt-2.5 sm:ps-5 sm:pt-4 ${cornerWidth ? '' : readAloud ? 'pe-24 sm:pe-28' : 'pe-12 sm:pe-14'}`}>
                                <CardChip tone={queue.flipped ? 'accent' : 'neutral'}>
                                    {queue.flipped ? t("Answer") : t("Question")}
                                </CardChip>

                                {/* Difficulty badge (higher difficulty = harder card).
                                    Not on a reported card: the corner says Reported
                                    there, and the card is not being rated. */}
                                {currentCard.difficulty > 0 && !currentReport && (
                                    <CardChip tone={difficultyTone(currentCard.difficulty)}>
                                        {t(difficultyLabel(currentCard.difficulty))}
                                    </CardChip>
                                )}
                            </div>

                            {/* Content. Autoplay is right here — this is a
                                session the learner opened, and on a listening
                                card the clip IS the question.

                                `min-h-full` on the inner column is what makes
                                one rule serve both cases: a short card has free
                                space and `justify-center` centres it, while a
                                long card grows the column past the scrollport,
                                which leaves no free space to distribute — so
                                centring quietly stops applying instead of
                                pushing content out of both ends. */}
                            <div data-card-scroll className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-10 sm:py-6 [@media(max-height:30rem)]:py-1 [@media(max-height:30rem)]:sm:py-1">
                                {/* Polite live region: each new card, and its
                                    answer on the flip, is read out once.
                                    Explain on its words, the front too: before
                                    the flip the model gets the selected words
                                    alone, and the rating stays the learner's. */}
                                <div className="flex min-h-full flex-col justify-center" aria-live="polite" data-explainable=""
                                    {...explainRegion(currentCard.node_id, currentCard.node_title, 'card', { unanswered: !queue.flipped })}>
                                    <ContentLang projectId={currentCard.project_id ?? projectId}>
                                    <CardFace
                                        front={currentCard.front}
                                        back={currentCard.back}
                                        extra={currentCard.extra}
                                        extraFront={currentCard.extra_front}
                                        say={currentCard.say}
                                        covers={currentCard.covers}
                                        flipped={queue.flipped}
                                        media={cardMedia}
                                        autoPlay
                                        size="review"
                                    />
                                    </ContentLang>
                                </div>
                            </div>
                        </div>
                    </div>
                    </div>

                </div>
            </div>

            {/* Rating footer. Outside the scroll area on purpose: these four
                buttons are the only thing the learner presses hundreds of times
                a session, so they are in the same place, at the same size, on
                every card — reachable by thumb without looking. They are laid
                out (not removed) before the flip, so revealing the answer never
                moves them either. Its colour runs on down through the strip the
                surface keeps clear of a phone's home indicator, and the buttons
                stay above it. */}
            <div className="shrink-0 border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 -mb-[var(--safe-bottom)] safe-pb-2 pt-1.5 sm:px-8 sm:safe-pb-3 sm:pt-3">
                <div className="w-full max-w-2xl mx-auto space-y-1.5 sm:space-y-2">
                    {reportHolds ? (
                        <>
                            <p className="text-center text-xs sm:text-sm text-muted">
                                {reportedLine(t, currentReport)}
                            </p>
                            <Button variant="primary" size="lg" block onClick={handlePass}>{t("Next card")}</Button>
                        </>
                    ) : (
                        <>
                        {/* Before the flip the Reveal answer button says what to
                            do (and the header shows its key), so the line stays
                            empty: it only holds its height for the question
                            the ratings answer. While ratings of this session
                            wait to be sent it says so, before the flip too:
                            the footer keeps its height as the card turns. */}
                        {waits ? <KeptNote saved={waits === 'saved'} many={waits !== 'undo'} centred /> : (
                            <p className="text-center text-xs sm:text-sm text-muted [@media(max-height:30rem)]:hidden" aria-hidden={!queue.flipped}>
                                {queue.flipped ? t("How well did you know this?") : ' '}
                            </p>
                        )}
                        {/* Before the flip, Reveal answer covers the row the
                            ratings will fill: the same place under the thumb,
                            and a real button for a keyboard or a screen reader
                            (the plate above is content, not a control). */}
                        <div data-rating-row className="relative">
                        {/* The card's full width (an easy target on a phone), but
                            an outline, not a fill: the card is what the learner
                            looks at, and a green bar under every question
                            shouted over it. */}
                        {!queue.flipped && (
                            <Button ref={revealRef} variant="neutral" size="lg" block onClick={() => queue.setFlipped(true)}
                                className="absolute inset-0 z-10 h-full">
                                {t("Reveal answer")}
                            </Button>
                        )}
                        <div ref={ratingsRef} role="group" aria-label={t("How well did you know this?")} tabIndex={-1}
                            data-rating-grid className={`transition-opacity outline-none ${queue.flipped ? '' : 'invisible opacity-0'}`} aria-hidden={!queue.flipped}>
                            {RATING_ORDER.map((rating, idx) => {
                                const days = computeNextInterval(currentCard, rating, new Date(), retention).intervalDays;
                                return (
                                <RatingButton
                                    key={rating}
                                    rating={rating}
                                    when={gapInWords(days)}
                                    onClick={() => confirmRate.press(rating, () => handleRate(rating))}
                                    armed={confirmRate.confirm ? confirmRate.armed === rating : undefined}
                                    disabled={!queue.flipped || saving}
                                    tabIndex={queue.flipped ? 0 : -1}
                                    // The digit is a KEYCAP, not a rank — it
                                    // names the key that presses this button.
                                    // On a device with no keys it is a line of
                                    // meaningless numerals across the busiest
                                    // control in the app, so it follows the same
                                    // rule as every other keyboard hint here
                                    // (usePhysicalKeyboard, never a width
                                    // breakpoint).
                                    keycap={hasKeyboard ? String(idx + 1) : undefined}
                                />
                                );
                            })}
                        </div>
                        </div>
                        </>
                    )}
                </div>
            </div>

            {editing && currentCard && (
                <FlashcardEditor
                    card={currentCard}
                    onClose={() => setEditing(false)}
                    onSaved={handleSaved}
                    onDeleted={ids => dropCard(...ids.map(id => cards.findIndex(c => c.id === id)).filter(i => i >= 0))}
                />
            )}
        </SessionSurface>
    );
}